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
"""Which networks of a project ask the DNS server that knows its private zones.

On a network with OVN, that server has the metadata address of the network. A
network uses it if its subnets hand out that address, and OVN does not take the
DNS queries for itself (internal_dns_enabled). Both are fields the project can
change, and this does it with the token of the user.
"""

import ipaddress

from openstack import exceptions

METADATA_OWNER = 'network:distributed'
INTERFACE_OWNERS = ('network:router_interface',
                    'network:router_interface_distributed',
                    'network:ha_router_replicated_interface')
# kubezoo sets one of them on the networks of its clusters, and also keeps
# their DNS servers: without those a cluster cannot find its own services.
CLUSTER_DOMAINS = {'cluster.local', 'svc.cluster.local'}
IDS = 50  # in one URL


class Refused(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def problem(network, subnets, ports, routers, shared):
    """Why a network cannot use private DNS, or an empty string.

    parallax-designate has the same rules, and is what decides. It is tested
    with the same network_rules.json: change both.

    :param routers: those of the project, by ID.
    :param shared: whether another project has access to the network.
    """
    on = _routers_of(ports)
    if on and (on[0] not in routers or
               routers[on[0]]['project_id'] != network['project_id']):
        return 'OtherProject'
    if len(on) > 1:
        return 'MultipleRouters'
    if network['router:external']:
        return 'ExternalNetwork'
    if network['shared'] or shared:
        return 'SharedNetwork'
    if network.get('internal_dns_enabled') is None:
        return 'OptionMissing'
    if not subnets:
        return 'NoSubnet'
    families = {}
    for subnet in subnets:
        if not subnet['enable_dhcp']:
            continue
        if subnet['ip_version'] in families:
            return 'MultipleSubnets'
        families[subnet['ip_version']] = subnet
    if not families:
        return 'NoDHCPSubnet'
    if 6 in families and (
            families[6]['ipv6_address_mode'] == 'dhcpv6-stateful' and
            not network.get('metadata_stateful_ipv6_address')):
        return 'StatefulMetadataOff'
    metadata = _metadata_addresses(ports)
    for version, subnet in families.items():
        address = _address(metadata.get(subnet['id']))
        if address is None or address.version != version:
            return 'NoMetadataAddress'
    return ''


def list_networks(neutron, project_id):
    """The networks of a project, for the browser."""
    out = [{
        'id': n.network['id'],
        'name': n.network['name'] or '',
        'router_id': (_routers_of(n.ports) or [''])[0],
        'enabled': n.enabled,
        'problem': n.problem,
        'dns_nameservers': sorted({
            a for s in n.subnets for a in s['dns_nameservers']}),
    } for n in _read(neutron, project_id)]
    out.sort(key=lambda n: (n['name'], n['id']))
    return out


def set_network(neutron, project_id, network_id, enabled, dns_nameservers):
    """Turn private DNS on or off for one network.

    :param dns_nameservers: what subnets hand out after it is turned off.
        Empty is the default of the cloud.
    """
    servers = [_address(a) for a in dns_nameservers]
    if None in servers:
        raise Refused(400, 'A DNS server is not an IP address')
    found = _read(neutron, project_id, network_id)
    if not found:
        raise Refused(404, 'The project has no such network')
    network = found[0]
    if network.problem == 'Kubernetes':
        raise Refused(409, 'The DNS servers of the network are managed by a '
                           'Kubernetes cluster')
    if enabled and network.problem:
        raise Refused(409, 'The network cannot use private DNS: ' +
                      network.problem)

    changes = []
    if network.network.get('internal_dns_enabled') is enabled:
        changes.append(('network', network.network,
                        {'internal_dns_enabled': not enabled}))
    metadata = _metadata_addresses(network.ports)
    for subnet in network.subnets:
        own = _address(metadata.get(subnet['id']))
        has = [_address(a) for a in subnet['dns_nameservers']]
        if enabled:
            want = [own] if subnet['enable_dhcp'] else has
        elif own in has:
            want = [a for a in servers if a.version == subnet['ip_version']]
        else:
            want = has      # it never asked there
        if want != has:
            changes.append(('subnet', subnet,
                            {'dns_nameservers': [str(a) for a in want]}))
    if not enabled:
        # Clients leave before the server does.
        changes.reverse()

    done = []
    try:
        for kind, item, fields in changes:
            before = {k: item[k] for k in fields}
            done.append((kind, _put(neutron, kind, item, fields), before))
    except exceptions.HttpException as e:
        for kind, item, before in reversed(done):
            try:
                _put(neutron, kind, item, before)
            except exceptions.HttpException:
                raise Refused(e.status_code or 500, (
                    'Only a part was changed, and could not be undone. '
                    'Check the network %s and its subnets') % network_id
                ) from e
        if e.status_code == 412:
            raise Refused(409, 'The network was changed in the meantime. '
                               'Look at it again') from e
        raise


class _Network:
    def __init__(self, network, subnets, ports, routers, shared):
        self.network = network
        self.subnets = subnets
        self.ports = ports
        self.problem = problem(network, subnets, ports, routers, shared)
        metadata = _metadata_addresses(ports)
        self.enabled = (
            not self.problem and not network['internal_dns_enabled'] and
            any(_address(metadata.get(s['id'])) in
                [_address(a) for a in s['dns_nameservers']]
                for s in subnets if s['id'] in metadata))
        if not self.problem and CLUSTER_DOMAINS.intersection(
                network.get('dns_search_domains') or ()):
            self.problem = 'Kubernetes'


def _read(neutron, project_id, network_id=None):
    where = {'id': network_id} if network_id else {}
    # An administrator would get the networks of everybody.
    networks = _list(neutron, 'networks', project_id=project_id, **where)
    ids = [n['id'] for n in networks]
    subnets = _of(neutron, 'subnets', 'network_id', ids)
    ports = _of(neutron, 'ports', 'network_id', ids,
                device_owner=(METADATA_OWNER,) + INTERFACE_OWNERS)
    routers = {r['id']: r for r in _list(neutron, 'routers',
                                         project_id=project_id)}
    # The field shared only tells whether it is shared with this project.
    shared = {p['object_id']
              for p in _of(neutron, 'rbac-policies', 'object_id', ids)}
    return [_Network(n, [s for s in subnets if s['network_id'] == n['id']],
                     [p for p in ports if p['network_id'] == n['id']],
                     routers, n['id'] in shared) for n in networks]


def _of(neutron, collection, key, ids, **query):
    out = []
    for i in range(0, len(ids), IDS):
        out += _list(neutron, collection, **{key: ids[i:i + IDS]}, **query)
    return out


def _list(neutron, collection, **query):
    # Not with the methods of openstacksdk: they drop fields it does not know.
    out = []
    # Neutron sorts pages by ID itself, and refuses to be asked for that where
    # rbac-policies are listed.
    query.update(limit=1000)
    seen = set()
    while True:
        response = neutron.get('/' + collection, params=query)
        exceptions.raise_from_response(response)
        page = response.json()[collection.replace('-', '_')]
        # rbac-policies have no pages: each time all of them are answered.
        page = [item for item in page if item['id'] not in seen]
        if not page:
            return out
        seen.update(item['id'] for item in page)
        out += page
        query['marker'] = page[-1]['id']


def _put(neutron, kind, item, fields):
    response = neutron.put(
        '/%ss/%s' % (kind, item['id']), json={kind: fields},
        headers={'If-Match': 'revision_number=%d' % item['revision_number']})
    exceptions.raise_from_response(response)
    return response.json()[kind]


def _metadata_addresses(ports):
    return {ip['subnet_id']: ip['ip_address']
            for p in ports if p['device_owner'] == METADATA_OWNER
            for ip in p['fixed_ips']}


def _routers_of(ports):
    return sorted({p['device_id'] for p in ports
                   if p['device_owner'] in INTERFACE_OWNERS})


def _address(text):
    try:
        return ipaddress.ip_address(text) if isinstance(text, str) else None
    except ValueError:
        return None
