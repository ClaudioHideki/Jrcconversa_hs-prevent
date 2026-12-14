import { frontendURL } from '../../../helper/URLHelper';

export const routes = [
  {
    path: frontendURL('accounts/:accountId/sms-flux'),
    name: 'sms_flux_reports',
    component: () => import('./Index.vue'),
    meta: { permissions: ['administrator'] },
  },
];
