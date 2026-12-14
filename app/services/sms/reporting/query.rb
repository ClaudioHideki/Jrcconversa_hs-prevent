class Sms::Reporting::Query
  ZONE = 'America/Sao_Paulo'.freeze
  STATUSES = { 'pending' => 0, 'delivered' => 1, 'read' => 2, 'failed' => 3 }.freeze
  PHONE_FILTER = <<~SQL.squish.freeze
    (messages.message_type = ? AND messages.inbox_id IN (?)) OR
    (messages.message_type = ? AND regexp_replace(contacts.phone_number, '[^0-9]', '', 'g') LIKE ?)
  SQL
  attr_reader :scope, :start_date, :end_date

  def initialize(account:, inbox_ids:, params:, configurations:)
    @params = params.to_h.stringify_keys
    @configurations = configurations
    initialize_dates
    @scope = base_scope(account, inbox_ids).where(created_at: time_range)
    apply_filters
  end

  def summary
    counts = scope.group(:message_type).count
    sent = counts.fetch('outgoing', 0)
    received = counts.fetch('incoming', 0)
    failed = scope.where(message_type: 1, status: 3).count
    {
      sent: sent, received: received, total: sent + received, failed: failed,
      pending: scope.where(message_type: 1, status: 0).count,
      failure_rate: sent.zero? ? nil : (100.0 * failed / sent).round(2)
    }.merge(activity_metrics)
  end

  def page
    number = [Integer(@params.fetch('page', 1)), 1].max
    raise ArgumentError, 'Page too large' if number > 100_000

    order = @params['order'] == 'asc' ? :asc : :desc
    column = { 'date' => 'messages.created_at', 'status' => 'messages.status', 'direction' => 'messages.message_type',
               'characters' => 'char_length(messages.content)' }.fetch(@params['sort'], 'messages.created_at')
    records = scope.includes(conversation: :contact).order(Arel.sql("#{column} #{order}"), id: order).offset((number - 1) * 50).limit(50)
    { rows: serialize(records), page: number, per_page: 50, total: scope.count }
  end

  # Keyset pagination for downloads; new messages cannot extend an ongoing export.
  def export_page
    snapshot = @params['snapshot_id'].presence&.then { |id| Integer(id) } || scope.maximum(:id) || 0
    after = Integer(@params.fetch('after_id', 0))
    raise ArgumentError, 'Invalid export cursor' if snapshot.negative? || after.negative?

    records = scope.includes(conversation: :contact).where('messages.id > ? AND messages.id <= ?', after, snapshot).order(id: :asc).limit(500).to_a
    { rows: serialize(records), snapshot_id: snapshot, next_id: records.last&.id, complete: records.length < 500 }
  end

  private

  def initialize_dates
    @start_date = Date.iso8601(@params.fetch('start_date', Time.current.in_time_zone(ZONE).to_date.to_s))
    @end_date = Date.iso8601(@params.fetch('end_date', @start_date.to_s))
    raise ArgumentError, 'Invalid date interval' if @end_date < @start_date
  end

  def base_scope(account, inbox_ids)
    Message.reorder(nil).joins(:conversation)
           .joins('LEFT JOIN contacts ON contacts.id = conversations.contact_id AND contacts.account_id = messages.account_id')
           .where(account_id: account.id, inbox_id: inbox_ids, message_type: [0, 1])
           .where(conversations: { account_id: account.id, inbox_id: inbox_ids })
           .where('conversations.inbox_id = messages.inbox_id')
  end

  def time_range
    zone = Time.find_zone!(ZONE)
    following_day = end_date + 1
    start_time = zone.local(start_date.year, start_date.month, start_date.day)
    finish_time = zone.local(following_day.year, following_day.month, following_day.day)
    start_time...finish_time
  end

  def activity_metrics
    { unique_contacts: scope.distinct.count('contacts.phone_number'),
      average_characters: scope.average(Arel.sql('char_length(messages.content)')).to_f.round(1),
      daily: series('YYYY-MM-DD'), hourly: series('HH24'),
      failures: series('YYYY-MM-DD', scope.where(message_type: 1, status: 3)), statuses: status_distribution }
  end

  def status_distribution
    scope.group(:message_type, :status).count.map do |(direction, status), count|
      label = direction == 'incoming' ? 'received' : STATUSES.key(Message.statuses.fetch(status))
      { direction: direction, status: label, count: count }
    end
  end

  def apply_filters
    @scope = scope.where(inbox_id: Integer(@params['inbox_id'])) if @params['inbox_id'].present?
    apply_direction if @params['direction'].present?
    apply_status if @params['status'].present?
    @scope = scope.where('messages.content ILIKE ?', "%#{ActiveRecord::Base.sanitize_sql_like(@params['content'])}%") if @params['content'].present?
    %w[from to].each do |direction|
      apply_phone(direction) if @params[direction].present?
    end
  end

  def apply_direction
    raise ArgumentError, 'Invalid direction' unless %w[incoming outgoing].include?(@params['direction'])

    @scope = scope.where(message_type: @params['direction'])
  end

  def apply_status
    @scope = if @params['status'] == 'received'
               scope.where(message_type: 0)
             else
               scope.where(message_type: 1, status: STATUSES.fetch(@params['status']))
             end
  rescue KeyError
    raise ArgumentError, 'Invalid status'
  end

  def apply_phone(direction)
    phone = @params[direction].gsub(/\D/, '')
    raise ArgumentError, 'Invalid phone filter' if phone.empty?

    matching_ids = @configurations.filter_map { |id, config| id.to_i if config['sender'].to_s.include?(phone) }
    fixed_type, contact_type = direction == 'from' ? [1, 0] : [0, 1]
    @scope = scope.where(PHONE_FILTER, fixed_type, matching_ids, contact_type, "%#{phone}%")
  end

  def series(format, records = scope)
    time = "to_char(messages.created_at AT TIME ZONE 'UTC' AT TIME ZONE '#{ZONE}', '#{format}')"
    data = records.group(Arel.sql(time), :message_type).count.map do |(period, direction), count|
      { period: period, direction: direction, count: count }
    end
    data.sort_by { |row| row[:period] }
  end

  def serialize(records)
    records.map do |message|
      phone = message.conversation.contact&.phone_number.to_s.gsub(/\D/, '')
      sender = @configurations.dig(message.inbox_id.to_s, 'sender').to_s
      incoming = message.incoming?
      {
        id: message.id, inbox_id: message.inbox_id, date: message.created_at.in_time_zone(ZONE).iso8601,
        from: incoming ? phone : sender, to: incoming ? sender : phone,
        content: message.content.to_s, characters: message.content.to_s.length,
        direction: incoming ? 'incoming' : 'outgoing', status: incoming ? 'received' : STATUSES.key(message.status_before_type_cast)
      }
    end
  end
end
