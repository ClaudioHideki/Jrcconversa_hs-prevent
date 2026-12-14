class Api::V1::Accounts::SmsFluxReportsController < Api::V1::Accounts::BaseController
  before_action :authorize_reporting
  rescue_from ArgumentError, with: :invalid_request

  def show
    render json: { account_id: Current.account.id, company: Current.account.name, can_configure: super_admin?,
                   integrations: accessible_inboxes.map { |inbox| integration(inbox) },
                   users: configuration_users,
                   api_url: "#{request.base_url}/api/v1/accounts/#{Current.account.id}/sms_flux_reports",
                   connection: 'online', checked_at: Time.current.iso8601 }
  end

  def messages
    query = report_query
    data = Rails.cache.fetch(['sms-flux-report', Current.account.id, allowed_ids, configurations, query_params.to_h], expires_in: 25.seconds) do
      query.page.merge(summary: query.summary, checked_at: Time.current.iso8601)
    end
    render json: data
  end

  def export
    render json: report_query.export_page
  end

  def update
    return head :forbidden unless super_admin?

    inbox = flux_inboxes.find(params.require(:inbox_id))
    store_configuration(inbox, configuration_value)
    show
  end

  private

  def configuration_users
    return [] unless super_admin?

    Current.account.users.map { |user| { id: user.id, name: user.name } }
  end

  def configuration_value
    input = params.require(:integration).permit(:name, :sender, :interval, :enabled, user_ids: []).to_h
    interval = Integer(input.fetch('interval', 30))
    ids = Array(input['user_ids']).map { |id| Integer(id) }.uniq
    validate_configuration!(input, interval, ids)
    input.merge('interval' => interval, 'enabled' => ActiveModel::Type::Boolean.new.cast(input['enabled']), 'user_ids' => ids)
  end

  def validate_configuration!(input, interval, ids)
    raise ArgumentError, 'Refresh interval must be between 30 and 3600 seconds' unless interval.between?(30, 3600)
    raise ArgumentError, 'Sender must have 10 to 15 digits' unless input['sender'].to_s.match?(/\A\d{10,15}\z/)
    raise ArgumentError, 'Name is required (maximum 100 characters)' unless input['name'].to_s.length.between?(1, 100)

    raise ArgumentError, 'Users must belong to this account' unless (ids - Current.account.account_users.pluck(:user_id)).empty?
  end

  def store_configuration(inbox, value)
    Current.account.with_lock do
      attributes = Current.account.custom_attributes || {}
      reports = attributes.fetch('sms_flux_reports', {}).merge(inbox.id.to_s => value)
      Current.account.update!(custom_attributes: attributes.merge('sms_flux_reports' => reports))
    end
  end

  def super_admin?
    Current.user.is_a?(SuperAdmin)
  end

  def configurations
    (Current.account.custom_attributes || {}).fetch('sms_flux_reports', {})
  end

  def flux_inboxes
    channels = Channel::Sms.where(account_id: Current.account.id, provider: 'flux').select(:id)
    Current.account.inboxes.where(channel_type: 'Channel::Sms', channel_id: channels)
  end

  def accessible_inboxes
    return flux_inboxes if super_admin? || Current.account_user.administrator?

    flux_inboxes.where(id: Current.user.assigned_inboxes.select(:id)).select do |inbox|
      Array(configurations.dig(inbox.id.to_s, 'user_ids')).include?(Current.user.id)
    end
  end

  def allowed_ids
    accessible_inboxes.filter_map { |inbox| inbox.id unless configurations.dig(inbox.id.to_s, 'enabled') == false }
  end

  def authorize_reporting
    return head :forbidden unless Current.user.is_a?(User)

    return if super_admin? || Current.account_user&.administrator? || accessible_inboxes.any?

    head :forbidden
  end

  def integration(inbox)
    config = configurations.fetch(inbox.id.to_s, {})
    { inbox_id: inbox.id, name: config.fetch('name', inbox.name), company: Current.account.name,
      sender: config['sender'], interval: config.fetch('interval', 30), enabled: config.fetch('enabled', true),
      user_ids: super_admin? ? config.fetch('user_ids', []) : [] }
  end

  def query_params
    params.permit(:start_date, :end_date, :inbox_id, :direction, :status, :from, :to, :content, :page, :sort, :order, :after_id, :snapshot_id)
  end

  def report_query
    Sms::Reporting::Query.new(account: Current.account, inbox_ids: allowed_ids, params: query_params, configurations: configurations)
  end

  def invalid_request(error)
    render json: { error: error.message }, status: :unprocessable_entity
  end
end
