require 'rails_helper'

RSpec.describe 'SMS Flux Excel export', type: :request do
  let(:account) { create(:account) }
  let(:channel) { create(:channel_sms, account: account, provider: 'flux', flux_account: 'test@example.invalid', flux_code: 'dummy-only') }
  let(:admin) { create(:user, account: account, role: :administrator) }
  let(:agent) { create(:user, account: account, role: :agent) }
  let(:conversation) { create(:conversation, account: account, inbox: channel.inbox) }
  let(:path) { "/api/v1/accounts/#{account.id}/sms_flux_reports" }
  let(:dates) { { start_date: '2026-12-01', end_date: '2026-12-09', inbox_id: channel.inbox.id } }

  it 'requires authentication' do
    get path
    expect(response).to have_http_status(:unauthorized)
  end

  it 'denies agents both metadata and export even when they belong to the Flux inbox' do
    create(:inbox_member, inbox: channel.inbox, user: agent)
    get path, headers: agent.create_new_auth_token
    expect(response).to have_http_status(:forbidden)
    get "#{path}/export", headers: agent.create_new_auth_token, params: dates
    expect(response).to have_http_status(:forbidden)
  end

  it 'lists only current-account Flux inboxes without credentials' do
    channel.inbox.update!(name: 'SMS_2')
    twilio = create(:channel_twilio_sms, account: account)
    twilio.inbox.update!(name: 'Twilio')
    get path, headers: admin.create_new_auth_token
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.fetch('inboxes')).to eq([{ 'id' => channel.inbox.id, 'name' => channel.inbox.name }])
    expect(response.body).not_to include('dummy-only', 'test@example.invalid', twilio.inbox.name)
  end

  it 'denies another account URL and another account inbox' do
    other = create(:channel_sms, provider: 'flux', flux_account: 'other@example.invalid', flux_code: 'dummy-only')
    get "/api/v1/accounts/#{other.account_id}/sms_flux_reports", headers: admin.create_new_auth_token
    expect(response).to have_http_status(:unauthorized)
    get "#{path}/export", headers: admin.create_new_auth_token, params: dates.merge(inbox_id: other.inbox.id)
    expect(response).to have_http_status(:not_found)
  end

  it 'does not export Twilio inboxes through this endpoint' do
    twilio = create(:channel_twilio_sms, account: account)
    get "#{path}/export", headers: admin.create_new_auth_token, params: dates.merge(inbox_id: twilio.inbox.id)
    expect(response).to have_http_status(:not_found)
  end

  it 'uses inclusive Brasilia dates and exports every incoming or outgoing record including private notes and routing copies' do
    create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :outgoing,
                     created_at: Time.iso8601('2026-12-01T02:59:59Z'))
    first = create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :outgoing,
                             status: :sent, created_at: Time.iso8601('2026-12-01T03:00:00Z'))
    note = create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :outgoing, private: true,
                            created_at: Time.iso8601('2026-12-05T12:00:00Z'))
    copy = create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :outgoing,
                            source_id: 'sms-scheduled-99999', content_attributes: { sms_scheduled_route: { message_id: 99_999 } },
                            created_at: Time.iso8601('2026-12-05T12:00:00Z'))
    last = create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :incoming,
                            created_at: Time.iso8601('2026-12-10T02:59:59Z'))
    create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :outgoing,
                     created_at: Time.iso8601('2026-12-10T03:00:00Z'))
    create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :activity,
                     created_at: Time.iso8601('2026-12-05T12:00:00Z'))
    get "#{path}/export", headers: admin.create_new_auth_token, params: dates
    expect(response).to have_http_status(:ok)
    rows = response.parsed_body.fetch('rows')
    expect(rows.pluck('id')).to eq([first.id, note.id, copy.id, last.id])
    expect(rows.first.fetch('date')).to eq('2026-12-01T00:00:00-03:00')
    expect(rows.first.fetch('status')).to eq('pending')
    expect(rows.last.fetch('status')).to eq('received')
  end

  it 'exports all cursor batches without changing records or including new messages after the first batch' do
    Message.insert_all!(Array.new(501) do
      { account_id: account.id, inbox_id: channel.inbox.id, conversation_id: conversation.id,
        message_type: 1, status: 0, content: 'Repeated text is a distinct record',
        created_at: Time.iso8601('2026-12-05T12:00:00Z'), updated_at: Time.iso8601('2026-12-05T12:00:00Z') }
    end)
    original_attributes = account.reload.custom_attributes
    expect do
      get "#{path}/export", headers: admin.create_new_auth_token, params: dates
    end.not_to change(Message, :count)
    expect(response).to have_http_status(:ok)
    first = response.parsed_body
    expect(first.fetch('rows').length).to eq(500)
    expect(first.fetch('complete')).to be false
    create(:message, account: account, inbox: channel.inbox, conversation: conversation, message_type: :outgoing,
                     created_at: Time.iso8601('2026-12-05T12:00:00Z'))
    get "#{path}/export", headers: admin.create_new_auth_token,
                          params: dates.merge(after_id: first.fetch('next_id'), snapshot_id: first.fetch('snapshot_id'))
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.fetch('rows').length).to eq(1)
    expect(response.parsed_body.fetch('complete')).to be true
    expect(account.reload.custom_attributes).to eq(original_attributes)
  end

  it 'rejects reversed dates and invalid cursors' do
    get "#{path}/export", headers: admin.create_new_auth_token, params: dates.merge(end_date: '2026-11-30')
    expect(response).to have_http_status(:unprocessable_entity)
    get "#{path}/export", headers: admin.create_new_auth_token, params: dates.merge(after_id: '-1')
    expect(response).to have_http_status(:unprocessable_entity)
  end
end
