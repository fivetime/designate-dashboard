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
    .module('designatedashboard.resources.os-designate-zone')
    .factory('designatedashboard.resources.os-designate-zone.scope', scopeService);

  scopeService.$inject = [
    'designatedashboard.resources.os-designate-zone.api',
    'designatedashboard.resources.util'
  ];

  /*
   * @ngdoc service
   * @name scopeService
   * @description Who sees a zone: everyone, the networks of one project, or
   * the networks behind one of its routers. Designate keeps this in the
   * attributes 'visibility' and 'router_id' of the zone.
   */
  function scopeService(api, util) {
    return {
      addToForm: addToForm,
      toAttributes: toAttributes,
      describe: describe
    };

    ///////////////

    /*
     * Runs onEnabled with the routers and the suffixes if private zones are offered. Nothing
     * depends on the scopes, so an error only leaves them out.
     */
    function whenEnabled(onEnabled) {
      return api.getScopes().then(function (response) {
        if (response.data.enabled) {
          onEnabled(response.data.routers, response.data.suffixes);
        }
      }).catch(angular.noop);
    }

    /*
     * Adds the choice to the form for a new zone.
     */
    function addToForm(config) {
      return whenEnabled(function (routers, suffixes) {
        var isPrivate = "model.type == 'PRIMARY' && model.visibility == 'private'";
        var titleMap = [{value: '', name: gettext('All routers of the project')}].concat(
          routers.map(function (router) {
            return {value: router.id, name: router.name || router.id};
          }));

        config.schema.properties.visibility = {type: 'string', enum: ['public', 'private']};
        config.schema.properties.router_id = {
          type: 'string',
          enum: titleMap.map(function (item) { return item.value; })
        };
        config.model.visibility = 'public';
        config.model.router_id = '';

        // A private zone is always primary, so ask after the type.
        var keys = config.form.map(function (item) { return item.key; });
        var fields = [{
          key: 'visibility',
          title: gettext('Visibility'),
          description: gettext('A private zone is answered only in networks of this project. ' +
            'It cannot be changed later.'),
          type: 'select',
          condition: "model.type == 'PRIMARY'",
          titleMap: [
            {value: 'public', name: gettext('Public')},
            {value: 'private', name: gettext('Private')}
          ]
        }, {
          key: 'router_id',
          title: gettext('Router'),
          description: gettext('Answer only in the networks behind this router. Zones for ' +
            'different routers can have the same name.'),
          type: 'select',
          condition: isPrivate,
          titleMap: titleMap
        }];
        if (suffixes.length) {
          fields.splice(1, 0, {
            type: 'help',
            condition: isPrivate,
            helpvalue: '<div class="alert alert-info">' + util.escape(interpolate(
              gettext('The name of a private zone has to end with: %s'),
              [suffixes.map(function (suffix) { return '.' + suffix; }).join(', ')])) + '</div>'
          });
        }
        config.form.splice.apply(config.form, [keys.indexOf('type') + 1, 0].concat(fields));
      });
    }

    /*
     * Turns the choice in a submitted model into attributes of the zone.
     */
    function toAttributes(model) {
      if (model.type === 'PRIMARY' && model.visibility === 'private') {
        model.attributes = angular.extend({}, model.attributes, {visibility: 'private'});
        if (model.router_id) {
          model.attributes.router_id = model.router_id;
        }
      }
      delete model.visibility;
      delete model.router_id;
    }

    /*
     * Sets 'scope' of each zone to a text for people.
     */
    function describe(zones) {
      // Read now: the caller may change the attributes afterwards.
      var attributes = zones.map(function (zone) { return zone.attributes || {}; });
      return whenEnabled(function (routers) {
        var names = {};
        routers.forEach(function (router) { names[router.id] = router.name; });
        zones.forEach(function (zone, i) {
          zone.scope = text(attributes[i], names);
        });
      });
    }

    function text(attributes, names) {
      if (attributes.visibility !== 'private') {
        return gettext('Public');
      }
      if (!attributes.router_id) {
        return gettext('Private, all routers of the project');
      }
      return interpolate(gettext('Private, router %s'),
                         [names[attributes.router_id] || attributes.router_id]);
    }
  }
})();
