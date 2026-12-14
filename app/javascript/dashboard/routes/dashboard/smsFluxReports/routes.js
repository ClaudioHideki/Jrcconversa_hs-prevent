import { frontendURL } from '../../../helper/URLHelper';

export const routes = [
  {
    path: frontendURL(
      'accounts/:accountId/sms-flux/:section(overview|history|reports|settings)?'
    ),
    name: 'sms_flux_reports',
    component: () => import('./Index.vue'),
    meta: { permissions: ['administrator', 'agent', 'custom_role'] },
  },
];

export const superAdminRoutes = [
  {
    path: '/super_admin/accounts/:accountId/sms-flux/:section(overview|history|reports|settings)?',
    name: 'super_admin_sms_flux_reports',
    component: () => import('./Index.vue'),
    meta: { permissions: ['administrator'], superAdminAccountSettings: true },
  },
];
