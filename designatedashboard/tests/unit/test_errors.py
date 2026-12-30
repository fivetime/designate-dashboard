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

import json
from unittest import mock

from django.test import SimpleTestCase
from openstack import exceptions
import requests

from designatedashboard.api.rest import designate


URL = 'http://designate-api.internal:9001/v2/zones'


def refusal(status, body, content_type='application/json'):
    """What openstacksdk raises for an answer of Designate."""
    response = requests.Response()
    response.status_code = status
    response.reason = 'Refused'
    response.url = URL
    response.request = requests.Request('POST', URL).prepare()
    response.headers['content-type'] = content_type
    response._content = (body if isinstance(body, bytes)
                         else json.dumps(body).encode())
    try:
        exceptions.raise_from_response(response)
    except exceptions.HttpException as e:
        return e


class ErrorsTest(SimpleTestCase):

    def setUp(self):
        super().setUp()
        patcher = mock.patch.object(designate, 'get_sdk_connection')
        self.dns = patcher.start().return_value.dns
        self.addCleanup(patcher.stop)

    def _call(self, view, method, data=None, **kwargs):
        request = mock.Mock(body=json.dumps(data or {}).encode())
        request.META = {'HTTP_X_REQUESTED_WITH': 'XMLHttpRequest'}
        request.headers = {'x-requested-with': 'XMLHttpRequest'}
        request.user.is_authenticated = True
        response = getattr(view(), method)(request, **kwargs)
        return response.status_code, json.loads(response.content)

    def _create(self):
        return self._call(designate.Zones, 'post', {
            'name': 'a.example.', 'type': 'PRIMARY', 'email': 'a@b.example'})

    def test_message(self):
        self.dns.create_zone.side_effect = refusal(
            409, {'code': 409, 'type': 'duplicate_zone',
                  'message': 'Duplicate Zone', 'request_id': 'req-1'})
        self.assertEqual((409, 'Duplicate Zone'), self._create())

    def test_invalid_fields(self):
        self.dns.create_zone.side_effect = refusal(
            400, {'code': 400, 'type': 'invalid_object', 'errors': {'errors': [
                {'path': ['records', 0], 'message': "'x' is not a 'txt'"},
                {'path': [], 'message': 'also this'}]}})
        self.assertEqual((400, "records.0: 'x' is not a 'txt'; also this"),
                         self._create())

    def test_no_reason(self):
        for body, kind in (({'code': 500, 'type': 'unknown'},
                            'application/json'),
                           ([], 'application/json'),
                           ({'errors': 'x'}, 'application/json'),
                           (b'{', 'application/json'),
                           (b'<html>bad</html>', 'text/html')):
            with self.subTest(body=body):
                self.dns.create_zone.side_effect = refusal(500, body, kind)
                status, message = self._create()
                self.assertEqual((500, ''), (status, message))

    def test_every_change(self):
        zone = {'email': 'a@b.example', 'ttl': 60}
        record = {'name': 'w.a.example.', 'type': 'A', 'ttl': 60,
                  'records': ['192.0.2.1']}
        ids = {'zone_id': 'z', 'rs_id': 'r'}
        error = refusal(403, {'code': 403, 'message': 'Not yours'})
        for view, method, data, kwargs, call in (
                (designate.Zone, 'patch', zone, {'zone_id': 'z'},
                 self.dns.update_zone),
                (designate.Zone, 'delete', None, {'zone_id': 'z'},
                 self.dns.delete_zone),
                (designate.RecordSets, 'post', record, {'zone_id': 'z'},
                 self.dns.create_recordset),
                (designate.RecordSet, 'put', record, ids,
                 self.dns.update_recordset),
                (designate.RecordSet, 'delete', None, ids,
                 self.dns.delete_recordset),
                (designate.DnsFloatingIp, 'patch', {'ptrdname': 'a.'},
                 {'fip_id': 'f'}, self.dns.update_floating_ip)):
            with self.subTest(view=view.__name__, method=method):
                call.side_effect = error
                self.assertEqual((403, 'Not yours'),
                                 self._call(view, method, data, **kwargs))

    def test_what_is_gone(self):
        """Deleted in another tab: that is an error, and not a success."""
        gone = refusal(404, {'code': 404, 'type': 'zone_not_found',
                             'message': 'Could not find Zone'})

        def delete(*args, ignore_missing=True):
            if not ignore_missing:
                raise gone

        self.dns.delete_zone.side_effect = delete
        self.dns.delete_recordset.side_effect = delete
        self.dns.get_zone.side_effect = gone
        self.dns.find_zone.return_value = None
        for view, method, kwargs in (
                (designate.Zone, 'get', {'zone_id': 'z'}),
                (designate.Zone, 'delete', {'zone_id': 'z'}),
                (designate.RecordSet, 'delete',
                 {'zone_id': 'z', 'rs_id': 'r'})):
            with self.subTest(view=view.__name__, method=method):
                self.assertEqual((404, 'Could not find Zone'),
                                 self._call(view, method, **kwargs))
