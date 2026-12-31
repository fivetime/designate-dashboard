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

  describe('a form', function() {
    var prefix = 'designatedashboard.resources.os-designate-';
    var $http, $q, $rootScope, answers, injector, opened, toast;

    // Horizon loads the fields of forms with its main module.
    beforeEach(module('designatedashboard', 'schemaForm'));

    beforeEach(inject(function($injector) {
      injector = $injector;
      $http = $injector.get('horizon.framework.util.http.service');
      $q = $injector.get('$q');
      $rootScope = $injector.get('$rootScope');
      toast = $injector.get('horizon.framework.widgets.toast.service');
      var spinner = $injector.get('horizon.framework.widgets.modal-wait-spinner.service');
      spyOn(spinner, 'showModalSpinner');
      spyOn(spinner, 'hideModalSpinner');
      spyOn($http, 'get').and.callFake(function(url) {
        return $q.when({data: url.indexOf('private-networks') < 0
          ? {enabled: true, routers: [{id: 'r1', name: 'gw'}], suffixes: []}
          : {networks: [{id: 'n1', name: 'net', enabled: false, problem: '',
                         dns_nameservers: []}]}});
      });
      opened = [];
    }));

    // Fills in the form each time it opens; null cancels it.
    function fill(values) {
      spyOn(injector.get('horizon.framework.widgets.form.ModalFormService'), 'open')
        .and.callFake(function(config) {
          var value = values[opened.length];
          opened.push(angular.copy(config));
          if (!value) {
            return $q.reject();
          }
          angular.extend(config.model, value);
          // The form empties the model and changes its fields when it goes away,
          // which is after the caller got them.
          var closed = $q.when({model: config.model});
          closed.then(function() {
            $q.when().then(function() {
              angular.forEach(config.model, function(v, key) { delete config.model[key]; });
              config.form.length = 0;
            });
          });
          return closed;
        });
    }

    function answer(method, list) {
      answers = list;
      if (method !== 'put') {
        spyOn($http, 'put').and.returnValue($q.when({}));
      }
      spyOn($http, method).and.callFake(function() {
        var next = answers.shift();
        return angular.isString(next) ? $q.reject({status: 400, data: next}) : $q.when(next);
      });
    }

    function perform(name, item) {
      var result;
      injector.get(prefix + name).perform(item).then(function(r) { result = r; });
      $rootScope.$apply();
      return result;
    }

    function helps(config) {
      return config.form.filter(function(f) { return f.type === 'help' && !f.condition; })
        .map(function(f) { return f.helpvalue; });
    }

    var input = {name: 'a.example.', email: 'a@b', description: 'mine', visibility: 'private',
                 router_id: 'r1', networks: ['n1'], attributes: [{key: 'az', value: 'x'}]};

    it('opens again with its input when the zone is refused', function() {
      fill([input, {name: 'a.internal.'}]);
      answer('post', ['The name has to be <below> internal.', {data: {id: 'z', name: 'a'}}]);
      var result = perform('zone.actions.create');
      expect(opened.length).toBe(2);
      expect(helps(opened[0])).toEqual([]);
      expect(opened[1].model).toEqual(angular.extend({type: 'PRIMARY', ttl: 3600}, input));
      expect(opened[1].form.length).toBe(opened[0].form.length + 1);
      expect(opened[1].form[0].helpvalue).toContain(
        'Unable to create the zone. The name has to be &lt;below&gt; internal.');
      expect($http.post.calls.mostRecent().args[1]).toEqual({
        type: 'PRIMARY', ttl: 3600, name: 'a.internal.', email: 'a@b', description: 'mine',
        attributes: {az: 'x', visibility: 'private', router_id: 'r1'}});
      expect($http.put.calls.count()).toBe(1);
      expect(result.created.length).toBe(1);
    });

    it('shows only the last reason', function() {
      fill([input, {}, {}]);
      answer('post', ['first', 'second', {data: {id: 'z', name: 'a'}}]);
      perform('zone.actions.create');
      expect(helps(opened[2]).length).toBe(1);
      expect(helps(opened[2])[0]).toContain('second');
    });

    it('can be left after a refusal', function() {
      fill([input, null]);
      answer('post', ['no']);
      expect(perform('zone.actions.create')).toBeUndefined();
      expect(opened.length).toBe(2);
      expect($http.post.calls.count()).toBe(1);
    });

    it('takes old errors away when it is sent again', function() {
      spyOn(toast, 'clearErrors');
      fill([input, {}]);
      answer('post', ['no', {data: {id: 'z', name: 'a'}}]);
      perform('zone.actions.create');
      expect(toast.clearErrors.calls.count()).toBe(1);
    });

    [
      ['zone.actions.update', 'patch', {ttl: 5},
       {id: 'z', name: 'a.', type: 'SECONDARY', masters: ['1.1.1.1']},
       {id: 'z', name: 'a.', type: 'SECONDARY', masters: [{address: '1.1.1.1'}], ttl: 5}],
      ['recordset.actions.create', 'post',
       {type: 'A', name: 'w.a.', ttl: 5, records: [{record: '1.1.1.1'}]}, {id: 'z'},
       {type: 'A', name: 'w.a.', ttl: 5, records: [{record: '1.1.1.1'}], zoneId: 'z'}],
      ['recordset.actions.update', 'put', {ttl: 5},
       {id: 'r', zone_id: 'z', name: 'w.a.', type: 'A', records: ['1.1.1.1']},
       {id: 'r', zoneId: 'z', name: 'w.a.', type: 'A', records: [{record: '1.1.1.1'}], ttl: 5}],
      ['floatingip.actions.set', 'patch', {ptrdname: 'w.a.', ttl: 5},
       {id: 'f', address: '1.1.1.1'}, {ptrdname: 'w.a.', ttl: 5, floatingIpId: 'f'}]
    ].forEach(function(row) {
      it('opens again with its input: ' + row[0], function() {
        fill([row[2], {}]);
        answer(row[1], ['no', {data: {id: 'x'}}]);
        var result = perform(row[0], row[3]);
        expect(opened.length).toBe(2);
        expect(opened[1].model).toEqual(row[4]);
        expect(helps(opened[1])[0]).toContain(' no');
        expect(result.created.length + result.updated.length).toBe(1);
        expect($http[row[1]].calls.argsFor(0)).toEqual($http[row[1]].calls.argsFor(1));
      });
    });

    describe('in its window', function() {
      var $document, $timeout;

      beforeEach(inject(function($injector) {
        $document = $injector.get('$document');
        $timeout = $injector.get('$timeout');
        var $window = $injector.get('$window');
        // The pages of Horizon come with all templates in the cache.
        var templates = ['modal-form', 'fields/array', 'fields/checkboxes', 'fields/default',
                         'fields/help', 'fields/select', 'fields/textarea'];
        templates.forEach(function(name) {
          var url = '/static/framework/widgets/form/' + name + '.html';
          var request = new $window.XMLHttpRequest();
          request.open('GET', url, false);
          request.send();
          expect(request.status).toBe(200);
          $injector.get('$templateCache').put(url, request.responseText);
        });
      }));

      afterEach(function() {
        angular.element($document[0].querySelectorAll('.modal, .modal-backdrop')).remove();
      });

      // The window before it is still there while it fades.
      function inWindow(selector) {
        return angular.element(
          $document[0].querySelectorAll('.modal:not([aria-hidden]) ' + selector));
      }

      function type(i, value) {
        inWindow('.form-control').eq(i).val(value).triggerHandler('input');
        inWindow('.form-control').eq(i).triggerHandler('change');
      }

      function submit() {
        expect(inWindow('.modal-footer .btn-primary').attr('disabled')).toBeUndefined();
        inWindow('.modal-footer .btn-primary').triggerHandler('click');
        $rootScope.$apply();
        $timeout.flush();
      }

      it('shows the reason and the input', function() {
        answer('post', ['The name has to be <below> internal.']);
        perform('zone.actions.create');
        expect(inWindow('.alert-danger').length).toBe(0);
        // The name, the description and the e-mail address come first.
        type(0, 'a.example.');
        type(1, 'mine');
        type(2, 'a@b');
        submit();
        expect($http.post.calls.count()).toBe(1);
        expect(inWindow('.alert-danger').text()).toBe(
          'Unable to create the zone. The name has to be <below> internal.');
        expect([0, 1, 2].map(function(i) { return inWindow('.form-control').eq(i).val(); }))
          .toEqual(['a.example.', 'mine', 'a@b']);
      });

      [
        ['without attributes', {}],
        ['with attributes', {visibility: 'private', router_id: 'r1'}],
        ['with attributes, from its page', 'router_id:r1, visibility:private, ']
      ].forEach(function(row) {
        it('updates a zone ' + row[0], function() {
          answer('patch', [{data: {id: 'z'}}]);
          perform('zone.actions.update', {
            id: 'z', name: 'a.internal.', type: 'PRIMARY', email: 'a@b', ttl: 60, masters: [],
            description: null, attributes: row[1]
          });
          type(1, 'mine');
          submit();
          expect($http.patch.calls.allArgs().map(function(args) { return args[1]; }))
            .toEqual([{email: 'a@b', ttl: 60, description: 'mine'}]);
        });
      });
    });

    it('starts empty for the next address', function() {
      fill([{ptrdname: 'w.a.'}, null, null]);
      answer('patch', ['no']);
      perform('floatingip.actions.set', {id: 'f', address: '1.1.1.1'});
      perform('floatingip.actions.set', {id: 'g', address: '1.1.1.2'});
      expect(opened[2].model).toEqual({ttl: 3600, floatingIpId: 'g'});
      expect(helps(opened[2])).toEqual([]);
    });
  });
})();
