/* global axios */
import ApiClient from './ApiClient';

class SmsFluxReportsAPI extends ApiClient {
  constructor() {
    super('sms_flux_reports', { accountScoped: true });
  }

  metadata(signal) {
    return axios.get(this.url, { signal });
  }

  messages(params, signal) {
    return axios.get(`${this.url}/messages`, { params, signal });
  }

  exportPage(params, signal) {
    return axios.get(`${this.url}/export`, { params, signal });
  }

  save(data) {
    return axios.patch(this.url, data);
  }
}

export default new SmsFluxReportsAPI();
