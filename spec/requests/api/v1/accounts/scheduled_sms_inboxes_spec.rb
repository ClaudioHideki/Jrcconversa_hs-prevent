require 'rails_helper'

RSpec.describe 'Scheduled SMS inbox presentation', type: :request do
  let(:twilio) { create(:channel_twilio_sms) }
  let(:flux) do
    create(:channel_sms, account: twilio.account, provider: 'flux', flux_account: 'test@example.invalid', flux_code: 'dummy-only')
  end
  let(:admin) { create(:user, account: twilio.account, role: :administrator) }
  let(:agent) { create(:user, account: twilio.account, role: :agent) }
  let(:contact) { create(:contact, account: twilio.account, phone_number: '+5511999999999') }

  it 'marks both configured inboxes without removing either inbox' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      get "/api/v1/accounts/#{twilio.account_id}/inboxes", headers: admin.create_new_auth_token
      expect(response).to have_http_status(:ok)
      marked = response.parsed_body.fetch('payload').select { |inbox| inbox['sms_scheduled_routing'] }
      expect(marked.pluck('id')).to contain_exactly(twilio.inbox.id, flux.inbox.id)
    end
  end

  it 'marks contactable inboxes without exposing credentials' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      get "/api/v1/accounts/#{twilio.account_id}/contacts/#{contact.id}/contactable_inboxes", headers: admin.create_new_auth_token
      expect(response).to have_http_status(:ok)
      inboxes = response.parsed_body.fetch('payload').pluck('inbox')
      expect(inboxes.count { |inbox| inbox['sms_scheduled_routing'] }).to eq(2)
      expect(inboxes.find { |inbox| inbox['id'] == twilio.inbox.id }['medium']).to eq('sms')
      expect(response.body).not_to include('auth_token', 'flux_code', 'callback_token')
    end
  end

  it 'does not expose the second inbox to an agent without access to it' do
    create(:inbox_member, user: agent, inbox: twilio.inbox)
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      get "/api/v1/accounts/#{twilio.account_id}/contacts/#{contact.id}/contactable_inboxes", headers: agent.create_new_auth_token
      expect(response).to have_http_status(:ok)
      inboxes = response.parsed_body.fetch('payload').pluck('inbox')
      expect(inboxes.pluck('id')).to eq([twilio.inbox.id])
      expect(inboxes.first['sms_scheduled_routing']).to be true
    end
  end

  it 'does not change responses when the feature is disabled' do
    flux
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: nil, SMS_SCHEDULE_FLUX_INBOX_ID: nil do
      get "/api/v1/accounts/#{twilio.account_id}/inboxes", headers: admin.create_new_auth_token
      expect(response.parsed_body.fetch('payload').none? { |inbox| inbox.key?('sms_scheduled_routing') }).to be true
    end
  end

  it 'does not advertise automatic routing for an invalid cross-account pair' do
    other = create(:channel_sms, provider: 'flux', flux_account: 'other@example.invalid', flux_code: 'dummy-only')
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: other.inbox.id.to_s do
      get "/api/v1/accounts/#{twilio.account_id}/inboxes", headers: admin.create_new_auth_token
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body.fetch('payload').none? { |inbox| inbox.key?('sms_scheduled_routing') }).to be true
    end
  end
end
