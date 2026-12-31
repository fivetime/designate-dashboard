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
    .module('designatedashboard.resources')
    .factory('designatedashboard.resources.form', formService);

  formService.$inject = [
    'designatedashboard.resources.util',
    'horizon.framework.widgets.form.ModalFormService',
    'horizon.framework.widgets.modal-wait-spinner.service',
    'horizon.framework.widgets.toast.service'
  ];

  /*
   * @ngdoc service
   * @name formService
   * @description Forms in a window that do not lose their input when what they
   * ask for is refused.
   */
  function formService(util, modalFormService, waitSpinner, toast) {
    return {
      open: open
    };

    ///////////////

    /*
     * Opens the form. If the change is refused, it opens again with the input
     * and the reason.
     *
     * @param {Object} config - for the ModalFormService
     * @param {string} working - what to show while the change is made
     * @param {Function} submit - makes the change of a model, returns a promise
     * @returns {Promise} what submit made, or undefined after a cancel. It is
     * never rejected.
     */
    function open(config, working, submit) {
      return show(config.model);

      function show(model, refusal) {
        // An open form changes its configuration, and clears the model when it closes.
        var shown = angular.extend({}, config, {
          schema: angular.copy(config.schema),
          form: angular.copy(config.form),
          model: angular.copy(model)
        });
        if (refusal) {
          shown.form.unshift({
            type: 'help',
            helpvalue: '<div class="alert alert-danger">' + util.escape(refusal) + '</div>'
          });
        }
        return modalFormService.open(shown).then(function (context) {
          var input = angular.copy(context.model);
          if (refusal) {
            toast.clearErrors();
          }
          waitSpinner.showModalSpinner(working);
          return submit(angular.copy(input)).then(function (result) {
            waitSpinner.hideModalSpinner();
            return result;
          }, function (error) {
            waitSpinner.hideModalSpinner();
            return show(input, error.explanation);
          });
        }, angular.noop);
      }
    }
  }
})();
