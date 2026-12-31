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
from django.test.utils import override_settings

from designatedashboard.api.rest import designate


class ZoneScopesTest(SimpleTestCase):

    def setUp(self):
        super().setUp()
        patcher = mock.patch.object(designate, 'get_sdk_connection')
        self.conn = patcher.start().return_value
        self.addCleanup(patcher.stop)

    def _get(self):
        request = mock.Mock(body=b'', headers={
            'x-requested-with': 'XMLHttpRequest'})
        request.META = {'HTTP_X_REQUESTED_WITH': 'XMLHttpRequest'}
        request.user.is_authenticated = True
        request.user.project_id = 'the-project'
        response = designate.ZoneScopes().get(request)
        return response.status_code, json.loads(response.content)

    def test_disabled_by_default(self):
        self.assertEqual((200, {'enabled': False, 'routers': [],
                                'suffixes': []}),
                         self._get())
        self.conn.network.routers.assert_not_called()

    @override_settings(DESIGNATE_PRIVATE_ZONES=True)
    def test_lists_the_routers_of_the_project_only(self):
        # An administrator, or a project a router is shared with, sees more
        # routers than a zone of this project can use.
        self.conn.network.routers.return_value = [
            mock.Mock(id='r2', project_id='the-project'),
            mock.Mock(id='r1', project_id='the-project'),
            mock.Mock(id='r3', project_id='other'),
        ]
        for router, name in zip(self.conn.network.routers.return_value,
                                ('web', '', 'foreign')):
            router.name = name
        self.assertEqual(
            (200, {'enabled': True, 'suffixes': [], 'routers': [
                {'id': 'r1', 'name': ''}, {'id': 'r2', 'name': 'web'}]}),
            self._get())
        self.conn.network.routers.assert_called_once_with(
            project_id='the-project')

    @override_settings(DESIGNATE_PRIVATE_ZONES=True)
    def test_neutron_failure_is_an_error(self):
        self.conn.network.routers.side_effect = Exception('no neutron')
        self.assertEqual(500, self._get()[0])

    @override_settings(DESIGNATE_PRIVATE_ZONES=True,
                       DESIGNATE_PRIVATE_ZONE_SUFFIXES=['internal', '.lan.'])
    def test_suffixes(self):
        self.conn.network.routers.return_value = []
        self.assertEqual(['internal.', 'lan.'], self._get()[1]['suffixes'])
