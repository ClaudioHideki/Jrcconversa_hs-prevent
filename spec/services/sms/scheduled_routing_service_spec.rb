require 'rails_helper'

RSpec.describe Sms::ScheduledRoutingService do
  let(:twilio) { create(:channel_twilio_sms) }
  let(:flux) do
    create(:channel_sms, account: twilio.account, provider: 'flux', flux_account: 'test@example.invalid',
                         flux_code: 'dummy-only', provider_config: { 'send_type' => '2' })
  end
  let(:conversation) { create(:conversation, account: twilio.account, inbox: twilio.inbox) }
  let(:message) { create(:message, conversation: conversation, account: twilio.account, inbox: twilio.inbox, message_type: :outgoing) }

  before do
    conversation.contact_inbox.update!(source_id: '+5511999999999')
  end

  {
    '00:00:00' => :twilio, '06:59:59' => :twilio, '07:00:00' => :flux,
    '21:58:59' => :flux, '21:59:00' => :twilio, '23:59:59' => :twilio
  }.each do |clock, provider|
    it "selects #{provider} at #{clock} in Brasilia regardless of UTC" do
      with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
        now = Time.find_zone!('America/Sao_Paulo').parse("2026-11-28 #{clock}").utc
        expect(described_class.target_for(twilio.inbox, now: now)).to eq(public_send(provider).inbox)
        expect(described_class.target_for(flux.inbox, now: now)).to eq(public_send(provider).inbox)
      end
    end
  end

  it 'is disabled without configuration' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: nil, SMS_SCHEDULE_FLUX_INBOX_ID: nil do
      expect(described_class.new(message).perform).to be false
      expect(message.reload.source_id).to be_nil
    end
  end

  it 'routes daytime Twilio messages once and preserves the original conversation and content' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      travel_to Time.iso8601('2026-11-28T15:00:00Z') do
        original = message
        expect(described_class.new(original).perform).to be true
        routed = flux.inbox.messages.last
        expect(routed.content).to eq(original.outgoing_content)
        expect(routed.conversation.contact).to eq(conversation.contact)
        expect(routed.conversation.contact_inbox.source_id).to eq('+5511999999999')
        expect(original.reload.conversation).to eq(conversation)
        expect(original.source_id).to eq("sms-scheduled-#{routed.id}")
        expect { described_class.new(original).perform }.not_to change(Message, :count)
      end
    end
  end

  it 'routes Flux to Twilio at night without changing inboxes or old history' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      travel_to Time.iso8601('2026-11-29T01:00:00Z') do
        flux_conversation = create(:conversation, account: twilio.account, inbox: flux.inbox, contact: conversation.contact)
        flux_conversation.contact_inbox.update!(source_id: '+5511999999999')
        origin = create(:message, account: twilio.account, inbox: flux.inbox, conversation: flux_conversation, message_type: :outgoing)
        expect(described_class.new(origin).perform).to be true
        routed = twilio.inbox.messages.last
        expect(routed.content_attributes['sms_scheduled_origin_id']).to eq(origin.id)
        expect(origin.reload.inbox).to eq(flux.inbox)
        expect(Inbox.exists?(twilio.inbox.id) && Inbox.exists?(flux.inbox.id)).to be true
      end
    end
  end

  it 'uses the original adapter when its inbox is already the scheduled target' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      travel_to Time.iso8601('2026-11-29T01:00:00Z') do
        expect(described_class.new(message).perform).to be false
        expect(message.reload.content_attributes['sms_scheduled_route']['inbox_id']).to eq(twilio.inbox.id)
      end
    end
  end

  it 'ignores private notes and incoming messages' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      message.update!(private: true)
      expect(described_class.new(message).perform).to be false
      message.update!(private: false, message_type: :incoming)
      expect(described_class.new(message).perform).to be false
    end
  end

  it 'rejects a destination from another account without sending on the original provider' do
    other = create(:channel_sms, provider: 'flux', flux_account: 'other@example.invalid', flux_code: 'dummy-only')
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: other.inbox.id.to_s do
      expect(described_class.new(message).perform).to be true
      expect(message.reload).to be_failed
      expect(message.source_id).to be_nil
    end
  end

  it 'does not schedule the delivery fallback for messages selected by the timetable' do
    message.update!(content_attributes: { sms_scheduled_route: { inbox_id: twilio.inbox.id } })
    expect { Sms::TwilioFallbackService.schedule(message) }.not_to have_enqueued_job(Sms::TwilioFallbackJob)
  end

  it 'synchronizes confirmed target status without claiming delivery in advance' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      travel_to Time.iso8601('2026-11-28T15:00:00Z') do
        described_class.new(message).perform
        routed = flux.inbox.messages.last
        expect(message.reload).to be_sent
        routed.update!(status: :delivered)
        described_class.sync_status(routed)
        expect(message.reload).to be_delivered
        routed.update!(status: :sent)
        described_class.sync_status(routed)
        expect(message.reload).to be_delivered
      end
    end
  end

  it 'dispatches only the linked message through the selected native adapter' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      travel_to Time.iso8601('2026-11-28T15:00:00Z') do
        expect(Twilio::SendOnTwilioService).not_to receive(:new)
        SendReplyJob.perform_now(message.id)
        routed = flux.inbox.messages.last
        adapter = instance_double(Sms::SendOnSmsService, perform: nil)
        expect(Sms::SendOnSmsService).to receive(:new).with(message: routed).and_return(adapter)
        SendReplyJob.perform_now(routed.id)
      end
    end
  end

  it 'rechecks an unsent linked message if its queue crosses the timetable boundary' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      travel_to Time.iso8601('2026-11-29T00:58:59Z') do
        described_class.new(message).perform
      end
      routed = flux.inbox.messages.last
      travel_to Time.iso8601('2026-11-29T00:59:01Z') do
        expect(described_class.new(routed).perform).to be true
        final_message = twilio.inbox.messages.last
        expect(final_message.content_attributes['sms_scheduled_origin_id']).to eq(routed.id)
        final_message.update!(source_id: 'SM-test', status: :delivered)
        described_class.sync_status(final_message)
        expect(message.reload).to be_delivered
      end
    end
  end

  it 'rejects a contact mismatch and rolls back destination records' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      travel_to Time.iso8601('2026-11-28T15:00:00Z') do
        create(:contact_inbox, inbox: flux.inbox, source_id: '+5511999999999')
        original = message
        expect { described_class.new(original).perform }.not_to change(Message, :count)
        expect(original.reload).to be_failed
        expect(original.source_id).to be_nil
      end
    end
  end

  it 'rejects WhatsApp as a timetable provider without sending' do
    twilio.update!(medium: :whatsapp)
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      expect(described_class.new(message).perform).to be true
      expect(message.reload).to be_failed
    end
  end

  it 'does not render already expanded Liquid a second time' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      travel_to Time.iso8601('2026-11-28T15:00:00Z') do
        original = message
        original.update!(content: 'literal {{contact.name}} and **markdown**')
        described_class.new(original).perform
        routed = flux.inbox.messages.last
        expect(routed.content).to eq(original.content)
        expect(routed.outgoing_content).to eq(original.outgoing_content)
      end
    end
  end

  it 'fails overlength text without sending on the other provider or saving a target message' do
    with_modified_env SMS_SCHEDULE_TWILIO_INBOX_ID: twilio.inbox.id.to_s, SMS_SCHEDULE_FLUX_INBOX_ID: flux.inbox.id.to_s do
      travel_to Time.iso8601('2026-11-28T15:00:00Z') do
        original = message
        original.update!(content: 'a' * 161)
        expect { described_class.new(original).perform }.not_to change(Message, :count)
        expect(original.reload).to be_failed
        expect(original.source_id).to be_nil
        expect(flux.inbox.messages.count).to eq(0)
      end
    end
  end

  it 'ignores forged self-referencing routing metadata instead of recursing' do
    original = message
    attributes = {
      sms_scheduled_origin_id: original.id,
      sms_scheduled_route: { message_id: original.id, inbox_id: original.inbox_id }
    }
    expect do
      original.update!(source_id: "sms-scheduled-#{original.id}", content_attributes: attributes)
    end.not_to raise_error
    expect(original.reload).to be_sent
  end
end
