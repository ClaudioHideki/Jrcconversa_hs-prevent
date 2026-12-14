class Api::V1::Accounts::SmsFluxReportsController < Api::V1::Accounts::BaseController
  before_action :authorize_export
  rescue_from ArgumentError, with: :invalid_request

  def show
    render json: { account_id: Current.account.id, company: Current.account.name,
                   inboxes: flux_inboxes.map { |inbox| { id: inbox.id, name: inbox.name } } }
  end

  def export
    inbox = flux_inboxes.find(params.require(:inbox_id))
    query = Sms::Reporting::Query.new(account: Current.account, inbox: inbox, params: export_params)
    render json: query.export_page
  end

  private

  def authorize_export
    head :forbidden unless Current.user.is_a?(User) && Current.account_user&.administrator?
  end

  def flux_inboxes
    channels = Channel::Sms.where(account_id: Current.account.id, provider: 'flux').select(:id)
    Current.account.inboxes.where(channel_type: 'Channel::Sms', channel_id: channels).order(:name)
  end

  def export_params
    params.permit(:start_date, :end_date, :after_id, :snapshot_id)
  end

  def invalid_request(error)
    render json: { error: error.message }, status: :unprocessable_entity
  end
end
