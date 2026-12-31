# Copyright (c) 2023 Binero
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#    http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

from designatedashboard import private_dns
from designatedashboard.sdk_connection import get_sdk_connection
from django.conf import settings
from django.views import generic
import functools
import logging

from openstack import exceptions

from openstack_dashboard.api.rest import urls
from openstack_dashboard.api.rest import utils as rest_utils


LOG = logging.getLogger(__name__)


def _sdk_object_to_list(object):
    """Converts an SDK generator object to a list of dictionaries.

    :param object: SDK generator object
    :returns: List of dictionaries
    """
    result_list = []
    for item in object:
        result_list.append(item.to_dict())
    return result_list


def _reason(error):
    """What Designate says is wrong, for the person at the browser.

    The text of the exception has the internal URL of the API, and not the
    fields that were refused.
    """
    try:
        body = error.response.json()
        if body.get('message'):
            return str(body['message'])
        if body.get('NeutronError'):
            return str(body['NeutronError']['message'])
        reasons = []
        for item in body['errors']['errors']:
            field = '.'.join(str(part) for part in item.get('path') or [])
            reasons.append(
                f"{field}: {item['message']}" if field else item['message'])
        return '; '.join(reasons)
    except (AttributeError, KeyError, TypeError, ValueError):
        return ''


def explain_refusal(function):
    """Answer with the reason when a service refuses something."""
    @functools.wraps(function)
    def wrapper(*args, **kwargs):
        try:
            return function(*args, **kwargs)
        except private_dns.Refused as e:
            raise rest_utils.AjaxError(e.status, str(e)) from e
        except exceptions.HttpException as e:
            LOG.info('A request was refused: %s', e)
            raise rest_utils.AjaxError(e.status_code or 500, _reason(e)) from e
    return wrapper


def create_zone(request):
    """Create zone."""
    data = request.DATA

    conn = get_sdk_connection(request)
    build_kwargs = dict(
        name=data['name'],
        type=data['type'],
    )
    if data.get('description', None):
        build_kwargs['description'] = data['description']
    if data['type'] == 'PRIMARY':
        build_kwargs['email'] = data['email']
        if data.get('ttl', None):
            build_kwargs['ttl'] = data['ttl']
    elif data['type'] == 'SECONDARY':
        build_kwargs['masters'] = data['masters']
    if data.get('attributes', None):
        build_kwargs['attributes'] = data['attributes']

    zone = conn.dns.create_zone(**build_kwargs)
    return zone.to_dict()


def update_zone(request, **kwargs):
    """Update zone."""
    data = request.DATA
    zone_id = kwargs.get('zone_id')

    conn = get_sdk_connection(request)
    build_kwargs = dict(
        email=data['email'],
        ttl=data['ttl'],
    )
    if data.get('description', None):
        build_kwargs['description'] = data['description']
    zone = conn.dns.update_zone(
        zone_id, **build_kwargs)
    return zone.to_dict()


@urls.register
class Zones(generic.View):
    """API for zones."""

    url_regex = r'dns/v2/zones/$'

    @rest_utils.ajax()
    def get(self, request):
        """List zones for current project."""
        conn = get_sdk_connection(request)
        zones = _sdk_object_to_list(conn.dns.zones())
        return {'zones': zones}

    @rest_utils.ajax(data_required=True)
    @explain_refusal
    def post(self, request):
        """Create zone."""
        return create_zone(request)


@urls.register
class Zone(generic.View):
    """API for zone."""
    url_regex = r'dns/v2/zones/(?P<zone_id>[^/]+)/$'

    @rest_utils.ajax()
    @explain_refusal
    def get(self, request, zone_id):
        """Get zone."""
        conn = get_sdk_connection(request)
        zone = conn.dns.get_zone(zone_id)
        return zone.to_dict()

    @rest_utils.ajax(data_required=True)
    @explain_refusal
    def patch(self, request, zone_id):
        """Edit zone."""
        kwargs = {'zone_id': zone_id}
        update_zone(request, **kwargs)

    @rest_utils.ajax()
    @explain_refusal
    def delete(self, request, zone_id):
        """Delete zone."""
        conn = get_sdk_connection(request)
        conn.dns.delete_zone(zone_id, ignore_missing=False)


@urls.register
class ZoneScopes(generic.View):
    """API for what a private zone of the current project can be limited to."""
    url_regex = r'dns/v2/zone-scopes/$'

    @rest_utils.ajax()
    def get(self, request):
        """Tell whether private zones are offered, and list the routers.

        The suffixes are what the names of private zones have to be below,
        nothing if any name will do.
        """
        if not getattr(settings, 'DESIGNATE_PRIVATE_ZONES', False):
            return {'enabled': False, 'routers': [], 'suffixes': []}
        conn = get_sdk_connection(request)
        project_id = request.user.project_id
        # Filter again: a router that belongs to another project cannot be
        # used, whoever is asking.
        routers = [{'id': router.id, 'name': router.name or ''}
                   for router in conn.network.routers(project_id=project_id)
                   if router.project_id == project_id]
        routers.sort(key=lambda router: (router['name'], router['id']))
        suffixes = [suffix.strip('.') + '.' for suffix in getattr(
            settings, 'DESIGNATE_PRIVATE_ZONE_SUFFIXES', [])]
        return {'enabled': True, 'routers': routers, 'suffixes': suffixes}


@urls.register
class PrivateNetworks(generic.View):
    """API for the networks of the project that can use private DNS."""
    url_regex = r'dns/v2/private-networks/$'

    @rest_utils.ajax()
    @explain_refusal
    def get(self, request):
        """List the networks, and what is in the way."""
        if not getattr(settings, 'DESIGNATE_PRIVATE_ZONES', False):
            return {'networks': []}
        conn = get_sdk_connection(request)
        return {'networks': private_dns.list_networks(
            conn.network, request.user.project_id)}


@urls.register
class PrivateNetwork(generic.View):
    """API for private DNS on one network."""
    url_regex = r'dns/v2/private-networks/(?P<network_id>[^/]+)/$'

    @rest_utils.ajax(data_required=True)
    @explain_refusal
    def put(self, request, network_id):
        """Turn private DNS on or off."""
        if not getattr(settings, 'DESIGNATE_PRIVATE_ZONES', False):
            raise private_dns.Refused(404, 'Private zones are not offered')
        servers = request.DATA.get('dns_nameservers') or []
        if not isinstance(servers, list):
            raise private_dns.Refused(400, 'dns_nameservers is not a list')
        conn = get_sdk_connection(request)
        private_dns.set_network(conn.network, request.user.project_id,
                                network_id, bool(request.DATA['enabled']),
                                servers)


def create_recordset(request, **kwargs):
    """Create recordset."""
    data = request.DATA
    zone_id = kwargs.get('zone_id')

    conn = get_sdk_connection(request)
    build_kwargs = dict(
        name=data['name'],
        type=data['type'],
        ttl=data['ttl'],
        records=data['records'],
    )
    if data.get('description', None):
        build_kwargs['description'] = data['description']

    rs = conn.dns.create_recordset(
        zone_id, **build_kwargs)
    return rs.to_dict()


def update_recordset(request, **kwargs):
    """Update recordset."""
    data = request.DATA
    zone_id = kwargs.get('zone_id')
    rs_id = kwargs.get('rs_id')

    conn = get_sdk_connection(request)

    build_kwargs = dict()
    if data.get('description', None):
        build_kwargs['description'] = data['description']
    if data.get('ttl', None):
        build_kwargs['ttl'] = data['ttl']
    if data.get('records', None):
        build_kwargs['records'] = data['records']

    build_kwargs['zone_id'] = zone_id
    rs = conn.dns.update_recordset(
        rs_id, **build_kwargs)
    return rs.to_dict()


def _populate_zone_id(items, zone_id):
    for item in items:
        item['zone_id'] = zone_id
    return items


@urls.register
class RecordSets(generic.View):
    """API for recordsets."""
    url_regex = r'dns/v2/zones/(?P<zone_id>[^/]+)/recordsets/$'

    @rest_utils.ajax()
    def get(self, request, zone_id):
        """Get recordsets."""
        conn = get_sdk_connection(request)
        rsets = _sdk_object_to_list(conn.dns.recordsets(zone_id))
        return {'recordsets': _populate_zone_id(rsets, zone_id)}

    @rest_utils.ajax(data_required=True)
    @explain_refusal
    def post(self, request, zone_id):
        """Create recordset."""
        kwargs = {'zone_id': zone_id}
        return create_recordset(request, **kwargs)


@urls.register
class RecordSet(generic.View):
    """API for recordset."""
    url_regex = r'dns/v2/zones/(?P<zone_id>[^/]+)/recordsets/(?P<rs_id>[^/]+)/$'  # noqa

    @rest_utils.ajax()
    def get(self, request, zone_id, rs_id):
        """Get recordset."""
        conn = get_sdk_connection(request)
        rs = conn.dns.get_recordset(rs_id, zone_id)
        rs_dict = rs.to_dict()
        rs_dict['zone_id'] = zone_id
        return rs_dict

    @rest_utils.ajax(data_required=True)
    @explain_refusal
    def put(self, request, zone_id, rs_id):
        """Edit recordset."""
        kwargs = {'zone_id': zone_id, 'rs_id': rs_id}
        update_recordset(request, **kwargs)

    @rest_utils.ajax()
    @explain_refusal
    def delete(self, request, zone_id, rs_id):
        """Delete recordset."""
        conn = get_sdk_connection(request)
        conn.dns.delete_recordset(rs_id, zone_id, ignore_missing=False)


@urls.register
class DnsFloatingIps(generic.View):
    """API for floatingips."""
    url_regex = r'dns/v2/reverse/floatingips/$'

    @rest_utils.ajax()
    def get(self, request):
        """Get floatingips."""
        conn = get_sdk_connection(request)
        fips = _sdk_object_to_list(conn.dns.floating_ips())
        return {'floatingips': fips}


def update_dns_floatingip(request, **kwargs):
    """Update recordset."""
    data = request.DATA
    fip_id = kwargs.get('fip_id')

    conn = get_sdk_connection(request)

    build_kwargs = dict(
        ptrdname=data['ptrdname'],
    )
    if data.get('description', None):
        build_kwargs['description'] = data['description']
    if data.get('ttl', None):
        build_kwargs['ttl'] = data['ttl']

    fip = conn.dns.update_floating_ip(
        fip_id, **build_kwargs)
    return fip.to_dict()


@urls.register
class DnsFloatingIp(generic.View):
    """API for dns floatingip."""
    url_regex = r'dns/v2/reverse/floatingips/(?P<fip_id>[^/]+)/$'

    @rest_utils.ajax()
    def get(self, request, fip_id):
        """Get floatingip."""
        conn = get_sdk_connection(request)
        fip = conn.dns.get_floating_ip(fip_id)
        return fip.to_dict()

    @rest_utils.ajax(data_required=True)
    @explain_refusal
    def patch(self, request, fip_id):
        """Edit floatingip."""
        kwargs = {'fip_id': fip_id}
        update_dns_floatingip(request, **kwargs)
