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

  describe('zone networks', function() {
    var $q, $rootScope, action, api, create, failing, list, modal, registry, sent, toast;

    beforeEach(module('designatedashboard'));

    beforeEach(inject(function($injector) {
      $q = $injector.get('$q');
      $rootScope = $injector.get('$rootScope');
      api = $injector.get('designatedashboard.resources.os-designate-zone.api');
      create = $injector.get('designatedashboard.resources.os-designate-zone.actions.create');
      action = $injector.get('designatedashboard.resources.os-designate-zone.actions.networks');
      modal = $injector.get('horizon.framework.widgets.form.ModalFormService');
      registry = $injector.get('horizon.framework.conf.resource-type-registry.service');
      toast = $injector.get('horizon.framework.widgets.toast.service');
      spyOn(toast, 'add');
      spyOn($injector.get('horizon.framework.widgets.modal-wait-spinner.service'),
            'showModalSpinner');
      list = [
        {id: 'n1', name: 'web', router_id: 'r1', enabled: false, problem: '',
         dns_nameservers: ['8.8.8.8']},
        {id: 'n2', name: '<b>on</b>', router_id: '', enabled: true, problem: '',
         dns_nameservers: ['10.0.0.2']},
        {id: 'n3', name: 'ext', router_id: '', enabled: false, problem: 'ExternalNetwork',
         dns_nameservers: []}
      ];
      sent = [];
      failing = [];
      spyOn(api, 'getScopes').and.returnValue($q.when({data: {
        enabled: true, suffixes: [], routers: [{id: 'r1', name: 'gw'}]}}));
      spyOn(api, 'getPrivateNetworks').and.callFake(function() {
        return list ? $q.when({data: {networks: list}}) : $q.reject();
      });
      spyOn(api, 'setPrivateNetwork').and.callFake(function(id, data) {
        sent.push([id, data]);
        return failing.indexOf(id) < 0 ? $q.when({}) : $q.reject();
      });
    }));

    function field(config, key) {
      return config.form.filter(function(item) { return item.key === key; })[0];
    }

    // Runs an action, fills its form in, and returns the form.
    function run(service, item, values) {
      var config;
      spyOn(modal, 'open').and.callFake(function(formConfig) {
        if (config) {
          return $q.reject();
        }
        config = angular.copy(formConfig);
        angular.extend(formConfig.model, values);
        return $q.when({model: formConfig.model});
      });
      service.perform(item);
      $rootScope.$apply();
      return config;
    }

    describe('form for a new zone', function() {
      var created;

      function submit(values, refuse) {
        spyOn(api, 'create').and.callFake(function(model) {
          created = model;
          expect(sent).toEqual([]);
          return refuse ? $q.reject({}) : $q.when({data: {id: 'z', name: model.name}});
        });
        return run(create, null, angular.extend(
          {name: 'a.internal.', email: 'a@b', visibility: 'private'}, values));
      }

      it('offers the networks that are not turned on, none chosen', function() {
        var config = submit({});
        expect(field(config, 'networks').titleMap).toEqual([
          {value: 'n1', name: 'web (router gw), DNS servers now: 8.8.8.8'}]);
        expect(config.model.networks).toEqual([]);
        expect(sent).toEqual([]);
        expect(created.networks).toBeUndefined();
      });

      it('turns the chosen ones on after the zone is created', function() {
        submit({networks: ['n1']});
        expect(sent).toEqual([['n1', {enabled: true}]]);
        expect(created.networks).toBeUndefined();
      });

      it('leaves networks alone when the zone is refused or public', function() {
        submit({networks: ['n1']}, true);
        expect(sent).toEqual([]);
      });

      it('leaves networks alone for a public zone', function() {
        submit({networks: ['n1'], visibility: 'public'});
        expect(sent).toEqual([]);
        expect(created.networks).toBeUndefined();
      });

      it('opens without them when they cannot be read', function() {
        list = null;
        var config = submit({});
        expect(field(config, 'visibility')).toBeDefined();
        expect(field(config, 'networks')).toBeUndefined();
        expect(created.name).toBe('a.internal.');
      });
    });

    describe('action', function() {
      var zone = {id: 'z', name: 'a.internal.', attributes: {visibility: 'private'}};

      it('is there for private zones only', function() {
        expect(registry.getResourceType('OS::Designate::Zone').itemActions.filter(
          function(a) { return a.id === 'networks'; }).length).toBe(1);

        function allowed(attributes) {
          var result = false;
          action.allowed({attributes: attributes}).then(
            function() { result = true; }, angular.noop);
          $rootScope.$apply();
          return result;
        }
        expect(allowed({visibility: 'private'})).toBe(true);
        // What the details page makes of them.
        expect(allowed('router_id:r1, visibility:private, ')).toBe(true);
        expect(allowed({visibility: 'public'})).toBe(false);
        expect(allowed('')).toBe(false);
        expect(allowed(undefined)).toBe(false);
      });

      it('shows what is on, and why others cannot be', function() {
        var config = run(action, zone, {});
        expect(field(config, 'networks').titleMap.map(function(i) { return i.name; })).toEqual([
          'web (router gw), DNS servers now: 8.8.8.8', '&lt;b&gt;on&lt;/b&gt;']);
        expect(config.model.networks).toEqual(['n2']);
        expect(JSON.stringify(config.form)).toContain('ext: external network');
        expect(sent).toEqual([]);
      });

      it('leaves the network of a cluster to the cluster', function() {
        list.push({id: 'n4', name: 'k8s', router_id: '', enabled: true, problem: 'Kubernetes',
                   dns_nameservers: ['10.0.0.2']});
        var config = run(action, zone, {networks: []});
        expect(field(config, 'networks').titleMap.map(function(i) { return i.value; }))
          .toEqual(['n1', 'n2']);
        expect(JSON.stringify(config.form)).toContain('These networks cannot be changed here:');
        expect(JSON.stringify(config.form)).toContain('k8s: managed by a Kubernetes cluster');
        expect(sent.map(function(s) { return s[0]; })).toEqual(['n2']);
      });

      it('changes only what was changed', function() {
        run(action, zone, {networks: ['n1'], dns_nameservers: ' 1.1.1.1, 8.8.8.8 '});
        expect(sent).toEqual([
          ['n1', {enabled: true}],
          ['n2', {enabled: false, dns_nameservers: ['1.1.1.1', '8.8.8.8']}]]);
        expect(toast.add.calls.allArgs().map(function(a) { return a[0]; }))
          .toEqual(['success']);
      });

      it('goes on after a failure, and does not claim success for it', function() {
        failing = ['n1'];
        run(action, zone, {networks: ['n1']});
        expect(sent.length).toBe(2);
        expect(toast.add.calls.mostRecent().args).toEqual(
          ['success', 'Private DNS was changed on 1 network.']);
      });

      it('says so when there is no network to choose', function() {
        list = [list[2]];
        var config = run(action, zone, {});
        expect(field(config, 'networks')).toBeUndefined();
        expect(JSON.stringify(config.form)).toContain('ext: external network');
      });
    });
  });
})();
