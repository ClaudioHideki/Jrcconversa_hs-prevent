class Sms::Reporting::Query
  ZONE = 'America/Sao_Paulo'.freeze
  STATUSES = { 0 => 'pending', 1 => 'delivered', 2 => 'read', 3 => 'failed' }.freeze

  def initialize(account:, inbox:, params:)
    @params = params.to_h.stringify_keys
    @scope = Message.reorder(nil).joins(:conversation)
                    .where(account_id: account.id, inbox_id: inbox.id, message_type: [0, 1])
                    .where(conversations: { account_id: account.id, inbox_id: inbox.id })
                    .where(created_at: time_range)
  end

  # Cursor batches include every authorized record, without extending the file
  # indefinitely when new messages arrive during the download.
  def export_page
    snapshot = @params['snapshot_id'].presence&.then { |id| Integer(id) } || @scope.maximum(:id) || 0
    after = Integer(@params.fetch('after_id', 0))
    raise ArgumentError, 'Invalid export cursor' if snapshot.negative? || after.negative?

    records = @scope.includes(conversation: :contact).where('messages.id > ? AND messages.id <= ?', after, snapshot)
                    .order(id: :asc).limit(500).to_a
    { rows: serialize(records), snapshot_id: snapshot,
      next_id: records.last&.id, complete: records.length < 500 }
  end

  private

  def time_range
    start_date = Date.iso8601(@params.fetch('start_date'))
    end_date = Date.iso8601(@params.fetch('end_date'))
    raise ArgumentError, 'Invalid date interval' if end_date < start_date

    zone = Time.find_zone!(ZONE)
    following_day = end_date + 1
    zone.local(start_date.year, start_date.month, start_date.day)...zone.local(following_day.year, following_day.month, following_day.day)
  rescue KeyError
    raise ArgumentError, 'Start and end dates are required'
  end

  def serialize(records)
    records.map do |message|
      contact = message.conversation.contact
      phone = contact&.account_id == message.account_id ? contact.phone_number.to_s.gsub(/\D/, '') : ''
      { id: message.id, date: message.created_at.in_time_zone(ZONE).iso8601,
        phone: phone, content: message.content.to_s,
        direction: message.incoming? ? 'incoming' : 'outgoing',
        status: message.incoming? ? 'received' : STATUSES.fetch(message.status_before_type_cast) }
    end
  end
end
