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

(function() {
  'use strict';

  describe('zone scope', function() {
    var $q, $rootScope, api, scope, scopes, create, modal, registry, toast;

    beforeEach(module('designatedashboard'));

    beforeEach(inject(function($injector) {
      $q = $injector.get('$q');
      $rootScope = $injector.get('$rootScope');
      api = $injector.get('designatedashboard.resources.os-designate-zone.api');
      scope = $injector.get('designatedashboard.resources.os-designate-zone.scope');
      create = $injector.get('designatedashboard.resources.os-designate-zone.actions.create');
      modal = $injector.get('horizon.framework.widgets.form.ModalFormService');
      registry = $injector.get('horizon.framework.conf.resource-type-registry.service');
      toast = $injector.get('horizon.framework.widgets.toast.service');
      spyOn($injector.get('horizon.framework.widgets.modal-wait-spinner.service'),
            'showModalSpinner');
      scopes = {
        enabled: true, suffixes: [], routers: [{id: 'r1', name: ''}, {id: 'r2', name: 'web'}]
      };
      spyOn(api, 'getScopes').and.callFake(function() {
        return scopes ? $q.when({data: scopes}) : $q.reject();
      });
      spyOn(api, 'getPrivateNetworks').and.returnValue($q.when({data: {networks: []}}));
      spyOn(toast, 'add');
    }));

    function field(config, key) {
      return config.form.filter(function(item) { return item.key === key; })[0];
    }

    // Opens the form, fills it in and returns what is sent to the API.
    function submit(values) {
      var sent, config;
      spyOn(modal, 'open').and.callFake(function(formConfig) {
        config = formConfig;
        angular.extend(formConfig.model, {name: 'a.internal.', email: 'a@b'}, values);
        return $q.when({model: formConfig.model});
      });
      spyOn(api, 'create').and.callFake(function(model) {
        sent = model;
        return $q.when({data: {id: 'z', name: model.name}});
      });
      create.perform();
      $rootScope.$apply();
      return {sent: sent, config: config};
    }

    describe('create form', function() {
      it('is unchanged when private zones are off', function() {
        scopes = {enabled: false, routers: []};
        var result = submit({});
        expect(field(result.config, 'visibility')).toBeUndefined();
        expect(field(result.config, 'router_id')).toBeUndefined();
        expect(result.sent).toEqual(
          {type: 'PRIMARY', ttl: 3600, name: 'a.internal.', email: 'a@b'});
      });

      it('opens without the choice when the scopes cannot be read', function() {
        scopes = null;
        var result = submit({});
        expect(field(result.config, 'visibility')).toBeUndefined();
        expect(result.sent.name).toBe('a.internal.');
      });

      it('offers the routers of the project, all of them first', function() {
        var result = submit({});
        expect(field(result.config, 'router_id').titleMap).toEqual([
          {value: '', name: 'All routers of the project'},
          {value: 'r1', name: 'r1'},
          {value: 'r2', name: 'web'}
        ]);
        expect(result.config.schema.properties.router_id.enum).toEqual(['', 'r1', 'r2']);
      });

      it('sends no attributes for a public zone', function() {
        expect(submit({}).sent).toEqual(
          {type: 'PRIMARY', ttl: 3600, name: 'a.internal.', email: 'a@b'});
      });

      it('forgets the router when the zone is made public again', function() {
        expect(submit({visibility: 'public', router_id: 'r2'}).sent.attributes).toBeUndefined();
      });

      it('sends a private zone for the whole project', function() {
        var sent = submit({visibility: 'private', router_id: ''}).sent;
        expect(sent.attributes).toEqual({visibility: 'private'});
        expect(sent.visibility).toBeUndefined();
        expect(sent.router_id).toBeUndefined();
      });

      it('sends a private zone for one router', function() {
        expect(submit({visibility: 'private', router_id: 'r2'}).sent.attributes)
          .toEqual({visibility: 'private', router_id: 'r2'});
      });

      it('keeps other attributes, and the choice wins over them', function() {
        expect(submit({
          visibility: 'private',
          router_id: 'r2',
          attributes: [{key: 'az', value: 'x'}, {key: 'router_id', value: 'r1'}]
        }).sent.attributes).toEqual({az: 'x', visibility: 'private', router_id: 'r2'});
      });

      describe('says what the name must end with', function() {
        function hint(suffixes) {
          scopes.suffixes = suffixes;
          var config = submit({}).config;
          return config.form.filter(function(item) { return item.type === 'help'; });
        }

        it('for private zones only', function() {
          var hints = hint(['internal.', '<b>.']);
          expect(hints.length).toBe(1);
          expect(hints[0].helpvalue).toContain(
            'The name of a private zone has to end with: .internal., .&lt;b&gt;.');
          ['private', 'public'].forEach(function(visibility) {
            expect($rootScope.$eval(hints[0].condition, {
              model: {type: 'PRIMARY', visibility: visibility}
            })).toBe(visibility === 'private');
          });
        });

        it('unless any name will do', function() {
          expect(hint([])).toEqual([]);
        });
      });

      it('offers the choice for primary zones only', function() {
        var result = submit({
          type: 'SECONDARY', visibility: 'private', router_id: 'r2', masters: [{address: '1'}]
        });
        expect(result.sent.attributes).toBeUndefined();
        expect(result.sent.type).toBe('SECONDARY');
        expect(result.sent.masters).toEqual(['1']);
        expect(shown(result.config)).toEqual([]);
        result.config.model.type = 'PRIMARY';
        expect(shown(result.config)).toEqual(['visibility', 'router_id']);
        result.config.model.visibility = 'public';
        expect(shown(result.config)).toEqual(['visibility']);
      });

      function shown(config) {
        return ['visibility', 'router_id'].filter(function(key) {
          return $rootScope.$eval(field(config, key).condition, {model: config.model});
        });
      }
    });

    describe('of a zone', function() {
      function describeZones(zones) {
        scope.describe(zones);
        $rootScope.$apply();
        return zones.map(function(zone) { return zone.scope; });
      }

      it('tells zones with the same name apart', function() {
        expect(describeZones([
          {attributes: {}},
          {attributes: {visibility: 'public'}},
          {attributes: {visibility: 'private'}},
          {attributes: {visibility: 'private', router_id: 'r2'}},
          {attributes: {visibility: 'private', router_id: 'r1'}},
          {attributes: {visibility: 'private', router_id: 'gone'}},
          {}
        ])).toEqual([
          'Public', 'Public', 'Private, all routers of the project',
          'Private, router web', 'Private, router r1', 'Private, router gone', 'Public'
        ]);
      });

      it('is left out when private zones are off', function() {
        scopes = {enabled: false, routers: []};
        expect(describeZones([{attributes: {visibility: 'private'}}])).toEqual([undefined]);
      });

      it('is left out when the scopes cannot be read', function() {
        scopes = null;
        expect(describeZones([{attributes: {visibility: 'private'}}])).toEqual([undefined]);
      });

      it('is in the list of zones', function() {
        var items;
        spyOn(api, 'list').and.returnValue($q.when({data: {zones: [
          {id: 'z', updated_at: 't', attributes: {visibility: 'private', router_id: 'r2'}}]}}));
        registry.getResourceType('OS::Designate::Zone').list().then(function(response) {
          items = response.data.items;
        });
        $rootScope.$apply();
        expect(items[0].scope).toBe('Private, router web');
      });
    });
  });
})();
