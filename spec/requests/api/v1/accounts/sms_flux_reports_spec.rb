require 'rails_helper'

RSpec.describe 'SMS Flux reports', type: :request do
  let(:account) { create(:account) }
  let(:channel) { create(:channel_sms, account: account, provider: 'flux', flux_account: 'test@example.invalid', flux_code: 'dummy-only') }
  let(:admin) { create(:user, account: account, role: :administrator) }
  let(:agent) { create(:user, account: account, role: :agent) }
  let(:conversation) { create(:conversation, account: account, inbox: channel.inbox) }
  let(:path) { "/api/v1/accounts/#{account.id}/sms_flux_reports" }
  let(:dates) { { start_date: '2026-12-01', end_date: '2026-12-09' } }

  around do |example|
    previous = Rails.application.env_config['action_dispatch.show_exceptions']
    Rails.application.env_config['action_dispatch.show_exceptions'] = false
    example.run
  ensure
    Rails.application.env_config['action_dispatch.show_exceptions'] = previous
  end

  before do
    Rails.cache.clear
    account.update!(custom_attributes: { sms_flux_reports: { channel.inbox.id.to_s => { sender: '5511922031825', interval: 30 } } })
  end

  it 'requires authentication' do
    get path
    expect(response).to have_http_status(:unauthorized)
  end

  it 'isolates metadata by account and only includes Flux inboxes' do
    create(:channel_twilio_sms, account: account)
    get path, headers: admin.create_new_auth_token
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.fetch('integrations').pluck('inbox_id')).to eq([channel.inbox.id])
    expect(response.body).not_to include('dummy-only', 'flux_credentials', 'api_access_token')
  end

  it 'denies ordinary agents and denies configuring reports as an administrator' do
    get path, headers: agent.create_new_auth_token
    expect(response).to have_http_status(:forbidden)
    patch path, headers: admin.create_new_auth_token, params: { inbox_id: channel.inbox.id, integration: { name: 'changed' } }
    expect(response).to have_http_status(:forbidden)
  end

  it 'requires both explicit permission and inbox membership for an agent' do
    account.custom_attributes['sms_flux_reports'][channel.inbox.id.to_s]['user_ids'] = [agent.id]
    account.save!
    get path, headers: agent.create_new_auth_token
    expect(response).to have_http_status(:forbidden)
    create(:inbox_member, user: agent, inbox: channel.inbox)
    get path, headers: agent.create_new_auth_token
    expect(response).to have_http_status(:ok)
  end

  it 'does not allow access to another account through the account URL' do
    other = create(:account)
    get "/api/v1/accounts/#{other.id}/sms_flux_reports", headers: admin.create_new_auth_token
    expect(response).to have_http_status(:unauthorized)
  end

  it 'includes the complete local day and does not claim that status zero is delivered' do
    create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :outgoing, status: :sent,
                     content: "Olá\n=SUM(1,1)", created_at: Time.iso8601('2026-12-01T03:00:00Z'))
    create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :incoming,
                     created_at: Time.iso8601('2026-12-10T02:59:59Z'))
    create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :incoming,
                     created_at: Time.iso8601('2026-12-10T03:00:00Z'))
    get "#{path}/messages", headers: admin.create_new_auth_token, params: dates
    expect(response).to have_http_status(:ok)
    body = response.parsed_body
    expect(body.fetch('total')).to eq(2)
    expect(body.dig('summary', 'sent')).to eq(1)
    expect(body.dig('summary', 'received')).to eq(1)
    expect(body.dig('summary', 'pending')).to eq(1)
    expect(body.dig('summary', 'statuses').find { |row| row['direction'] == 'outgoing' }['status']).to eq('pending')
    expect(body.fetch('rows').find { |row| row['direction'] == 'outgoing' }['status']).to eq('pending')
  end

  it 'combines direction, content and inbox filters and keeps distinct message IDs' do
    2.times do
      create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :outgoing,
                       content: 'same 100% text', created_at: Time.iso8601('2026-12-05T12:00:00Z'))
    end
    create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :incoming,
                     content: 'different text', created_at: Time.iso8601('2026-12-05T12:00:00Z'))
    get "#{path}/messages", headers: admin.create_new_auth_token, params: dates.merge(direction: 'outgoing', content: '100%')
    expect(response.parsed_body.fetch('total')).to eq(2)
    expect(response.parsed_body.fetch('rows').pluck('id').uniq.length).to eq(2)
    get "#{path}/messages", headers: admin.create_new_auth_token, params: dates.merge(inbox_id: create(:channel_twilio_sms).inbox.id)
    expect(response.parsed_body.fetch('total')).to eq(0)
  end

  it 'exports beyond the displayed page without changing stored messages' do
    create_list(:message, 52, account: account, inbox: channel.inbox, conversation: conversation, message_type: :outgoing,
                              content: 'export', created_at: Time.iso8601('2026-12-05T12:00:00Z'))
    get "#{path}/messages", headers: admin.create_new_auth_token, params: dates
    expect(response.parsed_body.fetch('rows').size).to eq(50)
    expect do
      get "#{path}/export", headers: admin.create_new_auth_token, params: dates
    end.not_to change(Message, :count)
    body = response.parsed_body
    expect(body.fetch('rows').size).to eq(52)
    expect(body.fetch('complete')).to be true
    expect(body.fetch('rows').all? { |row| row['from'] == '5511922031825' }).to be true
    get "#{path}/export", headers: admin.create_new_auth_token, params: dates.merge(snapshot_id: body['snapshot_id'], after_id: body['next_id'])
    expect(response.parsed_body.fetch('rows')).to be_empty
  end

  it 'rejects invalid dates and status codes' do
    get "#{path}/messages", headers: admin.create_new_auth_token, params: dates.merge(start_date: 'bad')
    expect(response).to have_http_status(:unprocessable_entity)
    get "#{path}/messages", headers: admin.create_new_auth_token, params: dates.merge(status: 'invented')
    expect(response).to have_http_status(:unprocessable_entity)
  end

  it 'keeps private outgoing and internal routing records as explicitly requested for the manual export' do
    create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :outgoing, private: true,
                     created_at: Time.iso8601('2026-12-05T12:00:00Z'))
    create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :outgoing,
                     source_id: 'sms-scheduled-99999', content_attributes: { sms_scheduled_route: { message_id: 99_999 } },
                     created_at: Time.iso8601('2026-12-05T12:00:00Z'))
    get "#{path}/messages", headers: admin.create_new_auth_token, params: dates
    expect(response.parsed_body.fetch('total')).to eq(2)
  end

  it 'allows a Super Admin to configure a native integration without changing messages or schema' do
    super_admin = create(:user, type: 'SuperAdmin', account: account, role: :administrator)
    expect do
      patch path, headers: super_admin.create_new_auth_token, params: {
        inbox_id: channel.inbox.id, integration: { name: 'Native test', sender: '5511000000000', interval: 45, enabled: true, user_ids: [agent.id] }
      }
    end.not_to change(Message, :count)
    expect(response).to have_http_status(:ok)
    expect(account.reload.custom_attributes.dig('sms_flux_reports', channel.inbox.id.to_s, 'interval')).to eq(45)
  end

  it 'rejects configuration grants for a user from another account' do
    super_admin = create(:user, type: 'SuperAdmin', account: account, role: :administrator)
    outsider = create(:user)
    patch path, headers: super_admin.create_new_auth_token, params: {
      inbox_id: channel.inbox.id, integration: { name: 'Bad grant', sender: '5511000000000', interval: 30, user_ids: [outsider.id] }
    }
    expect(response).to have_http_status(:unprocessable_entity)
  end

  it 'provides a separate authenticated Super Admin configuration endpoint without requiring account membership' do
    root = create(:user, type: 'SuperAdmin', account: create(:account), role: :administrator)
    sign_in(root, scope: :super_admin)
    expect(account.account_users.where(user_id: root.id)).to be_empty
    patch "/super_admin/api/accounts/#{account.id}/sms_flux_reports", params: {
      inbox_id: channel.inbox.id, integration: { name: 'Global admin configuration', sender: '5511000000000', interval: 30, enabled: true }
    }
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.fetch('can_configure')).to be true
    expect(account.reload.custom_attributes.dig('sms_flux_reports', channel.inbox.id.to_s, 'sender')).to eq('5511000000000')
  end

  it 'does not accept an ordinary account administrator token on the Super Admin endpoint' do
    get "/super_admin/api/accounts/#{account.id}/sms_flux_reports", headers: admin.create_new_auth_token
    expect(response).to have_http_status(:unauthorized)
  end
end
