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
    .factory('designatedashboard.resources.os-designate-zone.networks', networksService);

  networksService.$inject = [
    '$q',
    'designatedashboard.resources.os-designate-zone.api',
    'horizon.framework.widgets.toast.service'
  ];

  /*
   * @ngdoc service
   * @name networksService
   * @description The networks of the project that resolve its private zones.
   * That is a property of a network, and not of a zone: one that is turned on
   * resolves all private zones that are for it.
   */
  function networksService($q, api, toast) {
    var consequences = gettext('The DNS servers of a network that is turned on are replaced, and ' +
      'OVN no longer resolves the names of its ports. Running instances change when they renew ' +
      'their DHCP lease or restart.');

    return {
      addToForm: addToForm,
      take: take,
      getFormConfig: getFormConfig,
      apply: apply
    };

    ///////////////

    /*
     * Adds the networks that could be turned on to the form for a new zone.
     * It is only an offer, so an error leaves it out.
     */
    function addToForm(config) {
      if (!config.schema.properties.visibility) {
        return $q.when();
      }
      return load().then(function (all) {
        var networks = all.filter(function (network) {
          return !network.enabled && !network.problem;
        });
        if (!networks.length) {
          return;
        }
        var keys = config.form.map(function (item) { return item.key; });
        config.schema.properties.networks = schema(networks);
        config.model.networks = [];
        config.form.splice(keys.indexOf('router_id') + 1, 0, angular.extend(
          field(networks, gettext('Turn on private DNS for networks')), {
            condition: "model.type == 'PRIMARY' && model.visibility == 'private'"
          }));
      }).catch(angular.noop);
    }

    /*
     * Takes the chosen networks out of the submitted model of a new zone.
     */
    function take(model) {
      var chosen = model.type === 'PRIMARY' && model.visibility === 'private' && model.networks;
      delete model.networks;
      return chosen || [];
    }

    /*
     * The form that turns networks on and off, and the networks in it.
     */
    function getFormConfig() {
      return load().then(function (all) {
        var usable = all.filter(function (network) { return !network.problem; });
        var others = all.filter(function (network) { return network.problem; });
        var config = {
          title: gettext('Private DNS Networks'),
          schema: {type: 'object', properties: {}},
          form: [],
          model: {}
        };
        if (usable.length) {
          config.schema.properties = {
            networks: schema(usable),
            dns_nameservers: {type: 'string'}
          };
          config.model.networks = usable.filter(function (network) {
            return network.enabled;
          }).map(function (network) { return network.id; });
          config.form.push(
            field(usable, gettext('Networks that resolve the private zones of the project')), {
              key: 'dns_nameservers',
              title: gettext('DNS servers for networks that are turned off'),
              description: gettext('IP addresses, separated by commas. Leave it empty for the ' +
                'default of the cloud.'),
              type: 'text'
            });
        } else {
          config.form.push(help(gettext('No network of the project can use private DNS.')));
        }
        if (others.length) {
          config.form.push(help([gettext('These networks cannot be changed here:')].concat(
            others.map(function (network) {
              return (network.name || network.id) + ': ' + reason(network.problem);
            }))));
        }
        return {config: config, networks: usable};
      });
    }

    /*
     * Turns networks on or off, one after the other.
     *
     * @param {Array} changes - [{id, enabled, dns_nameservers}]
     * What failed was already told by the API service. Never rejects.
     */
    function apply(changes) {
      var done = 0;
      return changes.reduce(function (before, change) {
        return before.then(function () {
          var data = {enabled: change.enabled};
          if (!change.enabled) {
            data.dns_nameservers = change.dns_nameservers;
          }
          return api.setPrivateNetwork(change.id, data)
            .then(function () { done++; }, angular.noop);
        });
      }, $q.when()).then(function () {
        if (done) {
          toast.add('success', interpolate(ngettext(
            'Private DNS was changed on %s network.',
            'Private DNS was changed on %s networks.', done), [done]));
        }
      });
    }

    function load() {
      return $q.all([api.getPrivateNetworks(), api.getScopes()]).then(function (responses) {
        var routers = {};
        responses[1].data.routers.forEach(function (router) {
          routers[router.id] = router.name;
        });
        return responses[0].data.networks.map(function (network) {
          return angular.extend({router: routers[network.router_id] || network.router_id}, network);
        });
      });
    }

    function schema(networks) {
      return {
        type: 'array',
        items: {type: 'string', enum: networks.map(function (network) { return network.id; })}
      };
    }

    function field(networks, title) {
      return {
        key: 'networks',
        title: title,
        description: consequences,
        type: 'checkboxes',
        titleMap: networks.map(function (network) {
          return {value: network.id, name: escape(label(network))};
        })
      };
    }

    function label(network) {
      var text = network.name || network.id;
      if (network.router) {
        text = interpolate(gettext('%s (router %s)'), [text, network.router]);
      }
      if (!network.enabled && network.dns_nameservers.length) {
        text = interpolate(gettext('%s, DNS servers now: %s'),
                           [text, network.dns_nameservers.join(', ')]);
      }
      return text;
    }

    function help(lines) {
      return {
        type: 'help',
        helpvalue: '<p>' + [].concat(lines).map(escape).join('<br>') + '</p>'
      };
    }

    // The form shows these texts as HTML, and names can be anything.
    function escape(text) {
      return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function reason(problem) {
      return {
        OtherProject: gettext('its router belongs to another project'),
        MultipleRouters: gettext('on more than one router'),
        ExternalNetwork: gettext('external network'),
        SharedNetwork: gettext('shared with other projects'),
        OptionMissing: gettext('not supported by the network service'),
        NoSubnet: gettext('no subnet'),
        MultipleSubnets: gettext('more than one subnet with DHCP for an IP version'),
        NoDHCPSubnet: gettext('no subnet with DHCP'),
        StatefulMetadataOff: gettext('DHCPv6 stateful, without a metadata address'),
        Kubernetes: gettext('managed by a Kubernetes cluster'),
        NoMetadataAddress: gettext('no metadata address')
      }[problem] || problem;
    }
  }
})();
