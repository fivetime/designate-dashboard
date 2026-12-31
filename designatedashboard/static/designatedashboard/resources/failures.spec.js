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

  describe('a refused change', function() {
    var prefix = 'designatedashboard.resources.os-designate-';
    var $http, $q, $rootScope, injector, toast;

    beforeEach(module('designatedashboard'));

    beforeEach(inject(function($injector) {
      injector = $injector;
      $http = $injector.get('horizon.framework.util.http.service');
      $q = $injector.get('$q');
      $rootScope = $injector.get('$rootScope');
      toast = $injector.get('horizon.framework.widgets.toast.service');
      spyOn(toast, 'add');
      spyOn($injector.get('horizon.framework.widgets.modal-wait-spinner.service'),
            'showModalSpinner');
    }));

    function refuse(method, data) {
      spyOn($http, method).and.callFake(function() {
        return $q.reject({status: 409, data: data});
      });
    }

    function outcome(promise) {
      var result;
      promise.then(function() { result = 'success'; }, function() { result = 'failure'; });
      $rootScope.$apply();
      return result;
    }

    [
      ['zone', 'create', 'post', [{}], 'Unable to create the zone.'],
      ['zone', 'update', 'patch', ['z', {}], 'Unable to update the zone.'],
      ['zone', 'deleteZone', 'delete', ['z'], 'Unable to delete the zone.'],
      ['recordset', 'create', 'post', ['z', {}], 'Unable to create the record set.'],
      ['recordset', 'update', 'put', ['z', 'r', {}], 'Unable to update the record set.'],
      ['recordset', 'deleteRecordSet', 'delete', ['z', 'r'], 'Unable to delete the record set.'],
      ['floatingip', 'set', 'patch', ['f', {}], 'Unable to set the floating IP PTR record.'],
      ['floatingip', 'unset', 'patch', ['f'], 'Unable to set the floating IP PTR record.']
    ].forEach(function(row) {
      it('is a failure, with its reason: ' + row[0] + ' ' + row[1], function() {
        var api = injector.get(prefix + row[0] + '.api');
        refuse(row[2], 'Duplicate Zone');
        expect(outcome(api[row[1]].apply(api, row[3]))).toBe('failure');
        expect(toast.add.calls.allArgs()).toEqual([['error', row[4] + ' Duplicate Zone']]);
      });
    });

    [undefined, '', '<html>502 Bad Gateway</html>', {}].forEach(function(data) {
      it('is reported without a reason if that is ' + angular.toJson(data), function() {
        refuse('post', data);
        expect(outcome(injector.get(prefix + 'zone.api').create({}))).toBe('failure');
        expect(toast.add.calls.allArgs()).toEqual([['error', 'Unable to create the zone.']]);
      });
    });

    [0, -1].forEach(function(status) {
      it('tells to reload the page without an answer: ' + status, function() {
        spyOn($http, 'get').and.returnValue($q.reject({status: status, data: null}));
        expect(outcome(injector.get(prefix + 'zone.api').getPrivateNetworks())).toBe('failure');
        expect(outcome(injector.get(prefix + 'zone.api').getScopes())).toBe('failure');
        expect(toast.add.calls.allArgs().map(function(args) { return args[1]; })).toEqual([
          'Unable to retrieve the networks for private zones.',
          'Unable to retrieve the routers for private zones.'
        ].map(function(text) {
          return text + ' The server did not answer. If this page was open for a long time, ' +
            'reload it to sign in again.';
        }));
      });
    });

    it('does not break the create form', function() {
      var modal = injector.get('horizon.framework.widgets.form.ModalFormService');
      var hide = spyOn(
        injector.get('horizon.framework.widgets.modal-wait-spinner.service'), 'hideModalSpinner');
      spyOn(modal, 'open').and.returnValues($q.when({model: {name: 'a.example.'}}), $q.reject());
      spyOn($http, 'get').and.returnValue($q.when({data: {enabled: false, routers: []}}));
      refuse('post', 'Duplicate Zone');
      expect(outcome(injector.get(prefix + 'zone.actions.create').perform())).toBe('success');
      expect(hide).toHaveBeenCalled();
      expect(toast.add.calls.allArgs()).toEqual(
        [['error', 'Unable to create the zone. Duplicate Zone']]);
    });
  });
})();
