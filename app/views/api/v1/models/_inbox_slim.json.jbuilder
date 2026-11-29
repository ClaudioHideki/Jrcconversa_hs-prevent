json.id resource.id
json.avatar_url resource.try(:avatar_url)
json.channel_id resource.channel_id
json.name resource.name
json.channel_type resource.channel_type
json.sms_scheduled_routing true if Sms::ScheduledRoutingService.enabled_for?(resource)
json.provider resource.channel.try(:provider)
