/* global axios */
import ApiClient from './ApiClient';

class SmsFluxReportsAPI extends ApiClient {
  constructor() {
    super('sms_flux_reports', { accountScoped: true });
  }

  metadata(signal) {
    return axios.get(this.url, { signal });
  }

  exportPage(params, signal) {
    return axios.get(`${this.url}/export`, { params, signal });
  }
}

export default new SmsFluxReportsAPI();
