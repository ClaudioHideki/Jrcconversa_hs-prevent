# SMS provider timetable

When the contact's only available inboxes belong to the configured SMS pair,
the new-conversation composer hides the entire Via field and selects the SMS
route automatically, without an extra label. The inboxes stay in Settings and
retain their separate histories. A single permitted member is also selected
automatically, without revealing or selecting its restricted peer. If other
channels are available or the schedule is disabled/invalid, the ordinary selector
remains available. Switching contacts refreshes the destination and
preserves the text draft. The worker still makes the final time-based decision.

Opt in by setting both environment variables on Rails and Sidekiq:

```
SMS_SCHEDULE_TWILIO_INBOX_ID=9
SMS_SCHEDULE_FLUX_INBOX_ID=11
```

These IDs match the previously diagnosed HS Prevent account; verify them before
activation. Names alone do not select inboxes. Without these variables routing is
unchanged. The configured inboxes must belong to the same account; Twilio must be
SMS, not WhatsApp, and the other channel must be Flux. Invalid configuration fails
the affected message instead of silently using a different provider.

The worker selects Twilio from 21:59:00 through 06:59:59 and Flux from 07:00:00
through 21:58:59 in America/Sao_Paulo, every day. Selection happens when the worker
processes the message, not when the editor opens. Existing accepted messages are
never resent or migrated. Incoming messages and private notes are not routed.

If the selected provider differs, a linked outgoing message is created in that
provider's conversation with the same contact and normalized destination. The
original remains in its conversation with a reserved source ID, preventing the
original adapter from sending. Creation and reservation share a transaction and
row lock. The linked message uses the ordinary provider adapter and callbacks;
its status is reflected on the original. Replies enter the actual provider inbox.
The two conversation histories remain separate and no historical rows are moved.
The dashboard hides internal routing copies (identified by their exact reserved
source ID and linked target message ID) from message threads and card previews.
Only the actual provider message remains visible as the outgoing SMS. The routing
records remain stored for status synchronization and audit; existing unrelated
messages and replies remain visible. This does not merge or delete conversations.

Scheduled messages do not activate Twilio's 60-second Flux fallback, which could
otherwise violate the timetable. Text only is supported; attachments fail safely
when crossing providers. Flux validates its own length before sending. No automatic
second attempt is made through the other provider after a failure.
Provider-specific templates also fail safely when crossing providers; ordinary
text composed in the conversation is supported. Direct provider campaign APIs
that bypass SendReplyJob are outside this conversation-message routing rule.

Deployment and live SMS tests are separate actions. No schema migration is needed.
To disable future selection, remove both variables and restart the application
and worker through the normal deployment process. An unsent linked message checks
the clock again when its job starts, so a queue crossing 07:00 or 21:59 cannot
silently select the previous period's provider. Accepted messages are never rerouted.
