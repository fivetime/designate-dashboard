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

# This file is to be included for configuring application which relates
# to dns(Designate) functions.
from django.conf import settings

settings.POLICY_FILES.update({
    'dns': 'designate_policy.yaml'
})

settings.DEFAULT_POLICY_FILES.update({
    'dns': 'default_policies/designate.yaml'
})

# Offer private zones, for the whole project or for one router, when a zone is
# created. Designate must have a private pool (see private_pool_ids in
# designate.conf) whose zones have the attribute visibility:private.
# DESIGNATE_PRIVATE_ZONES = False

# What the names of private zones have to be below, for a hint in the form. Set
# it to private_zone_suffixes in designate.conf. Empty: any name will do.
# DESIGNATE_PRIVATE_ZONE_SUFFIXES = ['internal.']
