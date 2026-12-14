module SmsFluxReportAdminSession
  private

  # Devise Token Auth replaces current_super_admin with token lookup. These
  # reporting routes use the existing Super Admin browser session instead.
  def current_super_admin
    @current_super_admin ||= warden.authenticate(scope: :super_admin)
  end
end
