/**
 * Licensed under the Apache License, Version 2.0 (the "License"); you may
 * not use this file except in compliance with the License. You may obtain
 * a copy of the License at
 *
 *    http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
 * WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the
 * License for the specific language governing permissions and limitations
 * under the License.
 */

(function () {
  'use strict';

  angular
    .module('designatedashboard.resources.os-designate-zone.actions')
    .factory('designatedashboard.resources.os-designate-zone.actions.networks', action);

  action.$inject = [
    '$q',
    'designatedashboard.resources.os-designate-zone.networks',
    'horizon.framework.widgets.form.ModalFormService',
    'horizon.framework.widgets.modal-wait-spinner.service'
  ];

  /*
   * @ngDoc factory
   * @name designatedashboard.resources.os-designate-zone.actions.networks
   *
   * @Description
   * Brings up the networks that resolve private zones, to turn them on and off.
   */
  function action($q, zoneNetworks, schemaFormModalService, waitSpinner) {
    return {
      allowed: allowed,
      perform: perform
    };

    ///////////////

    function allowed(zone) {
      var attributes = zone && zone.attributes || {};
      // The details page turns them into text.
      var isPrivate = angular.isString(attributes)
        ? attributes.split(', ').indexOf('visibility:private') >= 0
        : attributes.visibility === 'private';
      return isPrivate ? $q.when() : $q.reject();
    }

    function perform() {
      return zoneNetworks.getFormConfig().then(function (form) {
        return schemaFormModalService.open(form.config).then(function (context) {
          return submit(form.networks, context.model);
        });
      }).catch(angular.noop);
    }

    function submit(networks, model) {
      var servers = (model.dns_nameservers || '').split(/[\s,]+/).filter(Boolean);
      var changes = networks.map(function (network) {
        return {
          id: network.id,
          enabled: (model.networks || []).indexOf(network.id) >= 0,
          was: network.enabled,
          dns_nameservers: servers
        };
      }).filter(function (change) { return change.enabled !== change.was; });
      if (!changes.length) {
        return $q.when();
      }
      waitSpinner.showModalSpinner(gettext('Changing Networks'));
      return zoneNetworks.apply(changes).then(function () {
        waitSpinner.hideModalSpinner();
      });
    }
  }
})();
