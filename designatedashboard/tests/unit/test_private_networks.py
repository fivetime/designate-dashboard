# Licensed under the Apache License, Version 2.0 (the "License"); you may
# not use this file except in compliance with the License. You may obtain
# a copy of the License at
#
#      http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
# WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the
# License for the specific language governing permissions and limitations
# under the License.

import copy
import json
import os
from unittest import mock

from django.test import SimpleTestCase
from django.test.utils import override_settings
import requests

from designatedashboard.api.rest import designate
from designatedashboard import private_dns


class RulesTest(SimpleTestCase):

    def test_rules(self):
        """The same cases as in parallax-designate, which decides."""
        path = os.path.join(os.path.dirname(__file__), 'network_rules.json')
        with open(path) as f:
            cases = json.load(f)
        self.assertTrue(cases)
        for case in cases:
            with self.subTest(case['name']):
                # That one is not in the way: it is what turning on changes.
                want = case['reason'].replace('InternalDNSEnabled',
                                              'Validated')
                self.assertEqual('' if want == 'Validated' else want,
                                 private_dns.problem(
                                     case['network'], case['subnets'],
                                     case['ports'],
                                     {r['id']: r for r in case['routers']},
                                     False))


class FakeNeutron:
    """The part of conn.network that is used, for the project p."""

    def __init__(self):
        self.data = {k: {} for k in ('networks', 'subnets', 'ports',
                                     'routers', 'rbac-policies')}
        self.puts = []
        self.gets = 0
        self.fail = {}      # path -> status

    def add(self, id, project='p', name='', router=None, dns=(),
            internal=True, v6=False,
            search=None):
        self.data['networks'][id] = {
            'id': id, 'name': name, 'project_id': project, 'shared': False,
            'router:external': False, 'internal_dns_enabled': internal,
            'metadata_stateful_ipv6_address': False, 'revision_number': 1}
        if search is not None:      # an extension
            self.data['networks'][id]['dns_search_domains'] = search
        fixed = []
        for version, address in ((4, '10.0.0.2'), (6, 'fd00::2'))[:1 + v6]:
            sid = 's%d-%s' % (version, id)
            self.data['subnets'][sid] = {
                'id': sid, 'network_id': id, 'project_id': project,
                'ip_version': version, 'enable_dhcp': True,
                'ipv6_address_mode': 'slaac' if version == 6 else None,
                'dns_nameservers': list(dns), 'revision_number': 1}
            fixed.append({'subnet_id': sid, 'ip_address': address})
        self.data['ports']['m-' + id] = {
            'id': 'm-' + id, 'network_id': id, 'device_id': 'ovnmeta-' + id,
            'device_owner': 'network:distributed', 'fixed_ips': fixed}
        if router:
            self.data['ports']['i-' + id] = {
                'id': 'i-' + id, 'network_id': id, 'device_id': router,
                'device_owner': 'network:router_interface', 'fixed_ips': []}

    def _answer(self, status, body):
        response = requests.Response()
        response.status_code = status
        response.url = 'http://neutron.internal'
        response.request = requests.Request('GET', response.url).prepare()
        response.headers['content-type'] = 'application/json'
        response._content = json.dumps(body).encode()
        return response

    @staticmethod
    def assert_ends(gets):
        if gets > 500:
            raise AssertionError('Neutron is asked forever')

    def get(self, path, params=None):
        if path in self.fail:
            return self._answer(self.fail[path], {'NeutronError': {
                'type': 'X', 'message': 'no', 'detail': ''}})
        kind = path.strip('/')
        params = dict(params or {})
        marker = params.pop('marker', '')
        params.pop('limit', None)
        # As Neutron does. It sorts pages by ID anyway.
        if ('sort_key' in params) != ('sort_dir' in params):
            return self._answer(400, {'NeutronError': {
                'type': 'BadRequest', 'detail': '', 'message':
                'The number of sort_keys and sort_dirs must be same'}})
        if params.pop('sort_key', None) and kind == 'rbac-policies':
            return self._answer(400, {'NeutronError': {
                'type': 'HTTPBadRequest', 'detail': '', 'message':
                "['id'] is invalid attribute for sort_keys"}})
        params.pop('sort_dir', None)
        self.gets += 1
        self.assert_ends(self.gets)
        page = 2
        if kind == 'rbac-policies':
            # Has no pages: Neutron answers everything, whatever the marker.
            marker, page = '', 1000
        items = [copy.deepcopy(v) for k, v in sorted(self.data[kind].items())
                 if k > marker]
        for key, want in params.items():
            want = want if isinstance(want, (list, tuple)) else [want]
            items = [i for i in items if i[key] in want]
        return self._answer(200, {kind.replace('-', '_'): items[:page]})

    def put(self, path, json=None, headers=None):
        self.puts.append((path, json))
        kind, id = path.strip('/').split('/')
        item = self.data[kind][id]
        status = self.fail.get(path)
        if (headers or {}).get('If-Match') != (
                'revision_number=%d' % item['revision_number']):
            status = 412
        if status:
            return self._answer(status, {'NeutronError': {
                'type': 'X', 'message': 'no', 'detail': ''}})
        item.update(json[kind[:-1]])
        item['revision_number'] += 1
        return self._answer(200, {kind[:-1]: item})


@override_settings(DESIGNATE_PRIVATE_ZONES=True)
class PrivateNetworksTest(SimpleTestCase):

    def setUp(self):
        super().setUp()
        patcher = mock.patch.object(designate, 'get_sdk_connection')
        self.neutron = FakeNeutron()
        patcher.start().return_value.network = self.neutron
        self.addCleanup(patcher.stop)
        self.neutron.data['routers']['r'] = {'id': 'r', 'project_id': 'p'}

    def _call(self, view, method, data=None, **kwargs):
        request = mock.Mock(body=json.dumps(data or {}).encode())
        request.META = {'HTTP_X_REQUESTED_WITH': 'XMLHttpRequest'}
        request.headers = {'x-requested-with': 'XMLHttpRequest'}
        request.user.is_authenticated = True
        request.user.project_id = 'p'
        response = getattr(view(), method)(request, **kwargs)
        content = json.loads(response.content) if response.content else None
        return response.status_code, content

    def _list(self):
        status, body = self._call(designate.PrivateNetworks, 'get')
        self.assertEqual(200, status, body)
        return body['networks']

    def _set(self, id, **data):
        return self._call(designate.PrivateNetwork, 'put', data,
                          network_id=id)

    def _state(self, id):
        return (self.neutron.data['networks'][id]['internal_dns_enabled'],
                [s['dns_nameservers']
                 for s in self.neutron.data['subnets'].values()
                 if s['network_id'] == id])

    def test_list(self):
        self.neutron.add('n1', name='web', router='r', dns=['8.8.8.8'])
        self.neutron.add('n2', name='on', dns=['10.0.0.2'], internal=False)
        self.neutron.add('n3', name='half', dns=['10.0.0.2'])
        self.neutron.add('n4', name='alien', router='x')
        self.neutron.add('n5', project='other', name='foreign')
        self.neutron.add('n6', name='given')
        self.neutron.data['rbac-policies']['b'] = {
            'id': 'b', 'object_id': 'n6', 'object_type': 'network'}
        self.assertEqual([
            {'id': 'n4', 'name': 'alien', 'router_id': 'x', 'enabled': False,
             'problem': 'OtherProject', 'dns_nameservers': []},
            {'id': 'n6', 'name': 'given', 'router_id': '', 'enabled': False,
             'problem': 'SharedNetwork', 'dns_nameservers': []},
            {'id': 'n3', 'name': 'half', 'router_id': '', 'enabled': False,
             'problem': '', 'dns_nameservers': ['10.0.0.2']},
            {'id': 'n2', 'name': 'on', 'router_id': '', 'enabled': True,
             'problem': '', 'dns_nameservers': ['10.0.0.2']},
            {'id': 'n1', 'name': 'web', 'router_id': 'r', 'enabled': False,
             'problem': '', 'dns_nameservers': ['8.8.8.8']},
        ], self._list())

    def test_turn_on(self):
        self.neutron.add('n', dns=['8.8.8.8'], v6=True)
        self.assertEqual(204, self._set('n', enabled=True)[0])
        self.assertEqual((False, [['10.0.0.2'], ['fd00::2']]),
                         self._state('n'))
        self.assertTrue(self._list()[0]['enabled'])
        # The network first: until then nobody would answer.
        self.assertEqual('/networks/n', self.neutron.puts[0][0])

    def test_turn_off(self):
        self.neutron.add('n', dns=['8.8.8.8'], v6=True)
        self._set('n', enabled=True)
        self.assertEqual(204, self._set(
            'n', enabled=False, dns_nameservers=['1.1.1.1', '2001:db8::1'])[0])
        self.assertEqual((True, [['1.1.1.1'], ['2001:db8::1']]),
                         self._state('n'))
        self.assertEqual('/networks/n', self.neutron.puts[-1][0])

    def test_turn_off_leaves_other_servers(self):
        self.neutron.add('n', dns=['8.8.8.8'], internal=False)
        self._set('n', enabled=False)
        self.assertEqual((True, [['8.8.8.8']]), self._state('n'))

    def test_nothing_to_do(self):
        self.neutron.add('n', dns=['10.0.0.2'], internal=False)
        self.assertEqual(204, self._set('n', enabled=True)[0])
        self.assertEqual([], self.neutron.puts)

    def test_failure_is_undone(self):
        self.neutron.add('n', dns=['8.8.8.8'], v6=True)
        self.neutron.fail['/subnets/s6-n'] = 409
        self.assertEqual((409, 'no'), self._set('n', enabled=True))
        self.assertEqual((True, [['8.8.8.8'], ['8.8.8.8']]),
                         self._state('n'))

    def test_changed_by_somebody_else(self):
        self.neutron.add('n', dns=['8.8.8.8'])
        real = self.neutron.put

        def put(path, **kwargs):
            if path == '/subnets/s4-n' and len(self.neutron.puts) == 1:
                self.neutron.data['subnets']['s4-n'].update(
                    dns_nameservers=['9.9.9.9'], revision_number=2)
            return real(path, **kwargs)

        with mock.patch.object(self.neutron, 'put', put):
            status, message = self._set('n', enabled=True)
        self.assertEqual(409, status)
        self.assertIn('meantime', message)
        self.assertEqual((True, [['9.9.9.9']]), self._state('n'))

    def test_refused(self):
        self.neutron.add('n', router='x')
        self.neutron.add('m', project='other')
        self.assertEqual(409, self._set('n', enabled=True)[0])
        self.assertEqual(404, self._set('m', enabled=True)[0])
        self.assertEqual(404, self._set('unknown', enabled=True)[0])
        for bad in ('x', ['x'], ['1.1.1.1', '<b>'], [1]):
            self.neutron.add('o', dns=['10.0.0.2'], internal=False)
            self.assertEqual(400, self._set(
                'o', enabled=False, dns_nameservers=bad)[0], bad)
        self.assertEqual([], self.neutron.puts)

    def test_network_of_a_cluster(self):
        """Its cluster keeps the DNS servers, and needs them."""
        for id, search in (('n1', ['cluster.local']),
                           ('n2', ['a.org', 'svc.cluster.local'])):
            self.neutron.add(id, dns=['10.0.0.2'], internal=False,
                             search=search)
        self.neutron.add('n3', dns=['10.0.0.2'], internal=False,
                         search=['mycluster.local'])
        self.neutron.add('n4', search=['cluster.local'], router='x')
        self.assertEqual(
            [('n1', True, 'Kubernetes'), ('n2', True, 'Kubernetes'),
             ('n3', True, ''), ('n4', False, 'OtherProject')],
            [(n['id'], n['enabled'], n['problem']) for n in self._list()])
        for enabled in (True, False):
            status, message = self._set('n1', enabled=enabled)
            self.assertEqual(409, status)
            self.assertIn('Kubernetes', message)
        self.assertEqual([], self.neutron.puts)
        self.assertEqual(204, self._set('n3', enabled=False)[0])

    def test_neutron_fails(self):
        self.neutron.add('n')
        for path in ('/networks', '/subnets', '/ports', '/routers',
                     '/rbac-policies'):
            self.neutron.fail = {path: 503}
            self.assertEqual((503, 'no'), self._call(
                designate.PrivateNetworks, 'get'), path)
            self.assertEqual((503, 'no'), self._set('n', enabled=True), path)
        self.assertEqual([], self.neutron.puts)

    @override_settings(DESIGNATE_PRIVATE_ZONES=False)
    def test_off_by_default(self):
        self.neutron.add('n')
        self.assertEqual([], self._list())
        self.assertEqual(404, self._set('n', enabled=True)[0])
        self.assertEqual([], self.neutron.puts)
