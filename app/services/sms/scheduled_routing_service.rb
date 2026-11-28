class Sms::ScheduledRoutingService
  KEY = 'sms_scheduled_route'.freeze

  def self.target_for(inbox, now: Time.current)
    ids = %w[SMS_SCHEDULE_TWILIO_INBOX_ID SMS_SCHEDULE_FLUX_INBOX_ID].map { |key| ENV[key].to_s }
    return unless ids.include?(inbox.id.to_s)
    raise ArgumentError, 'Configure both SMS schedule inbox IDs' unless ids.all? { |id| id.match?(/\A[1-9]\d*\z/) } && ids.uniq.size == 2

    twilio, flux = ids.map { |id| inbox.account.inboxes.find(id) }
    unless twilio.channel.is_a?(Channel::TwilioSms) && twilio.channel.sms? && flux.channel.is_a?(Channel::Sms) && flux.channel.flux?
      raise ArgumentError, 'SMS schedule requires Twilio SMS and Flux inboxes in the same account'
    end

    time = now.in_time_zone('America/Sao_Paulo')
    minute = time.hour * 60 + time.min
    minute >= 1319 || minute < 420 ? twilio : flux
  end

  def self.sync_status(message)
    origin_id = message.content_attributes['sms_scheduled_origin_id']
    return unless origin_id

    origin = message.account.messages.find_by(id: origin_id, source_id: "sms-scheduled-#{message.id}")
    return unless origin

    origin.with_lock do
      route = origin.content_attributes[KEY]
      next unless route && route['message_id'] == message.id && route['inbox_id'] == message.inbox_id
      next if origin.delivered? && !(message.delivered? || message.read?)
      next if origin.read? && !message.read?

      origin.update!(status: message.status, external_error: message.external_error)
    end
  end

  def initialize(message)
    @message = message
  end

  def perform
    return false unless @message.outgoing? && !@message.private? && @message.source_id.blank?
    return false if @message.content_type == 'voice_call' || routed_message?

    target = self.class.target_for(@message.inbox)
    return false unless target

    @message.with_lock do
      next true if @message.source_id.present?

      @message.update!(content_attributes: @message.content_attributes.merge(KEY => {
                        'inbox_id' => target.id, 'selected_at' => Time.current.iso8601
                      }))
      next false if target.id == @message.inbox_id

      route_to(target)
      true
    end
  rescue ArgumentError, ActiveRecord::RecordInvalid, ActiveRecord::RecordNotFound, Sms::Providers::FluxService::Error => e
    @message.update!(status: :failed, external_error: "SMS schedule: #{e.message}")
    true
  end

  private

  def routed_message?
    origin_id = @message.content_attributes['sms_scheduled_origin_id']
    origin_id.present? && @message.account.messages.exists?(id: origin_id, source_id: "sms-scheduled-#{@message.id}")
  end

  def route_to(target)
    raise ArgumentError, 'Scheduled SMS routing accepts text only' if @message.attachments.exists?

    routed = target_conversation(target).messages.build(
      account: @message.account, inbox: target, sender: @message.sender, message_type: :outgoing,
      content: @message.content, content_attributes: { 'sms_scheduled_origin_id' => @message.id }
    )
    # Content has already passed Liquid processing on the original message.
    routed.sms_routing_rendered = true
    routed.save!
    @message.update!(source_id: "sms-scheduled-#{routed.id}", content_attributes: @message.content_attributes.merge(
                      KEY => @message.content_attributes.fetch(KEY).merge('message_id' => routed.id)
                    ))
  end

  def target_conversation(target)
    phone = "+#{Sms::Providers::FluxService.normalize_phone(@message.conversation.contact_inbox.source_id)}"
    contact_inbox = target.contact_inboxes.find_or_initialize_by(source_id: phone)
    if contact_inbox.persisted? && contact_inbox.contact_id != @message.conversation.contact_id
      raise ArgumentError, 'Scheduled SMS destination belongs to another contact'
    end
    contact_inbox.contact = @message.conversation.contact
    contact_inbox.save!
    conversations = contact_inbox.conversations
    conversations = conversations.where.not(status: :resolved) unless target.lock_to_single_conversation
    conversations.last || Conversation.create!(
      account: target.account, inbox: target, contact_inbox: contact_inbox, contact: contact_inbox.contact
    )
  end
end
