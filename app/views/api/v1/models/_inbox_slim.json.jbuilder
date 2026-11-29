json.id resource.id
json.avatar_url resource.try(:avatar_url)
json.channel_id resource.channel_id
json.name resource.name
json.channel_type resource.channel_type
if Sms::ScheduledRoutingService.enabled_for?(resource)
  json.sms_scheduled_routing true
  json.medium resource.channel.medium if resource.twilio?
end
json.provider resource.channel.try(:provider)
