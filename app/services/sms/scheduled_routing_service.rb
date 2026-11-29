class Sms::ScheduledRoutingService
  KEY = 'sms_scheduled_route'.freeze

  def self.enabled_for?(inbox)
    target_for(inbox).present?
  rescue ArgumentError, ActiveRecord::RecordNotFound
    false
  end

  def self.target_for(inbox, now: Time.current)
    ids = %w[SMS_SCHEDULE_TWILIO_INBOX_ID SMS_SCHEDULE_FLUX_INBOX_ID].map { |key| ENV[key].to_s }
    return unless ids.include?(inbox.id.to_s)

    twilio, flux = configured_inboxes(inbox, ids)
    time = now.in_time_zone('America/Sao_Paulo')
    minute = (time.hour * 60) + time.min
    return twilio if minute >= 1319 || minute < 420

    flux
  end

  def self.configured_inboxes(inbox, ids)
    valid_ids = ids.all? { |id| id.match?(/\A[1-9]\d*\z/) } && ids.uniq.size == 2
    raise ArgumentError, 'Configure both SMS schedule inbox IDs' unless valid_ids

    twilio, flux = ids.map { |id| inbox.account.inboxes.find(id) }
    raise ArgumentError, 'SMS schedule requires Twilio SMS and Flux inboxes in the same account' unless valid_providers?(twilio, flux)

    [twilio, flux]
  end

  def self.valid_providers?(twilio, flux)
    twilio.channel.is_a?(Channel::TwilioSms) && twilio.channel.sms? && flux.channel.is_a?(Channel::Sms) && flux.channel.flux?
  end

  def self.sync_status(message)
    origin_id = message.content_attributes['sms_scheduled_origin_id']
    return unless origin_id

    origin = message.account.messages.where('id < ?', message.id).find_by(id: origin_id, source_id: "sms-scheduled-#{message.id}")
    return unless origin

    origin.with_lock do
      update_origin_status(origin, message)
    end
  end

  def self.update_origin_status(origin, message)
    route = origin.content_attributes[KEY]
    return unless route&.values_at('message_id', 'inbox_id') == [message.id, message.inbox_id]
    return if status_regression?(origin, message)

    attributes = origin.content_attributes.merge(KEY => route.merge('state' => routing_state(message)))
    origin.update!(status: message.status, external_error: message.external_error, content_attributes: attributes)
  end

  def self.status_regression?(origin, message)
    return !message.read? if origin.read?

    origin.delivered? && !(message.delivered? || message.read?)
  end

  def self.routing_state(message)
    return 'failed' if message.failed?
    return message.content_attributes.dig(KEY, 'state') || 'queued' if message.source_id.to_s.start_with?('sms-scheduled-')

    message.source_id.present? ? 'accepted' : 'queued'
  end

  def initialize(message)
    @message = message
  end

  def perform
    return false unless eligible?
    return false if @message.source_id.present?

    target = self.class.target_for(@message.inbox)
    return false unless target

    select_and_route(target)
  rescue ArgumentError, ActiveRecord::RecordInvalid, ActiveRecord::RecordNotFound, Sms::Providers::FluxService::Error => e
    @message.update!(status: :failed, external_error: "SMS schedule: #{e.message}")
    true
  end

  private

  def eligible?
    (@message.outgoing? || @message.template?) && !@message.private? && !@message.deleted && @message.content_type != 'voice_call'
  end

  def select_and_route(target)
    @message.with_lock do
      next true if @message.source_id.present?
      next false unless eligible?

      route = { 'inbox_id' => target.id, 'selected_at' => Time.current.iso8601 }
      @message.update!(content_attributes: @message.content_attributes.merge(KEY => route))
      next false if target.id == @message.inbox_id

      route_to(target)
      true
    end
  end

  def route_to(target)
    raise ArgumentError, 'Scheduled SMS routing accepts text only' if @message.attachments.exists?

    if @message.additional_attributes['template_params'].present?
      raise ArgumentError, 'Scheduled SMS routing requires a text body, not a provider template'
    end

    routed = target_conversation(target).messages.build(
      account: @message.account, inbox: target, sender: @message.sender, message_type: :outgoing,
      content: @message.content, content_attributes: { 'sms_scheduled_origin_id' => @message.id }
    )
    # Content has already passed Liquid processing on the original message.
    routed.sms_routing_rendered = true
    routed.save!
    route = @message.content_attributes.fetch(KEY).merge('message_id' => routed.id, 'state' => 'queued')
    @message.update!(source_id: "sms-scheduled-#{routed.id}", content_attributes: @message.content_attributes.merge(KEY => route))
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
