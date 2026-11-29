import {
  filterDuplicateSourceMessages,
  isScheduledSmsRoutingCopy,
  getLastMessage,
  getReadMessages,
  getUnreadMessages,
} from '../conversationHelper';
import {
  conversationData,
  lastMessageData,
  readMessagesData,
  unReadMessagesData,
} from './fixtures/conversationFixtures';

describe('conversationHelper', () => {
  describe('scheduled SMS routing copies', () => {
    const copy = {
      id: 100,
      message_type: 1,
      created_at: 100,
      source_id: 'sms-scheduled-101',
      content: 'Internal routing copy',
      content_attributes: {
        sms_scheduled_route: { message_id: 101, state: 'accepted' },
      },
    };

    it('recognizes only the reserved source linked to its target', () => {
      expect(isScheduledSmsRoutingCopy(copy)).toBe(true);
      expect(
        isScheduledSmsRoutingCopy({ ...copy, source_id: 'SM-real-provider' })
      ).toBe(false);
      expect(
        isScheduledSmsRoutingCopy({ ...copy, content_attributes: {} })
      ).toBe(false);
      expect(
        isScheduledSmsRoutingCopy({ ...copy, source_id: 'sms-scheduled-999' })
      ).toBe(false);
      expect(isScheduledSmsRoutingCopy(null)).toBe(false);
    });

    it('also recognizes transformed API records and queued intermediate copies', () => {
      expect(
        isScheduledSmsRoutingCopy({
          sourceId: 'sms-scheduled-101',
          contentAttributes: {
            smsScheduledRoute: { messageId: 101, state: 'queued' },
          },
        })
      ).toBe(true);
    });

    it('does not repeat an origin copy as the conversation preview', () => {
      const previous = {
        id: 99,
        message_type: 0,
        created_at: 99,
        content: 'Actual reply',
      };
      expect(
        getLastMessage({
          messages: [previous, copy],
          last_non_activity_message: copy,
        })
      ).toEqual(previous);
      expect(
        getLastMessage({ messages: [copy], last_non_activity_message: copy })
      ).toBeUndefined();
    });

    it('preserves the actual provider message and does not mutate stored history', () => {
      const sent = {
        ...copy,
        id: 101,
        source_id: 'SM-real-provider',
        content_attributes: { sms_scheduled_origin_id: 100 },
      };
      const messages = [copy, sent];
      expect(
        getLastMessage({ messages, last_non_activity_message: sent })
      ).toEqual(sent);
      expect(messages).toEqual([copy, sent]);
    });
  });
  describe('#filterDuplicateSourceMessages', () => {
    it('returns messages without duplicate source_id and all messages without source_id', () => {
      const input = [
        { source_id: null, id: 1 },
        { source_id: '', id: 2 },
        { id: 3 },
        { source_id: 'wa_1', id: 4 },
        { source_id: 'wa_1', id: 5 },
        { source_id: 'wa_1', id: 6 },
        { source_id: 'wa_2', id: 7 },
        { source_id: 'wa_2', id: 8 },
        { source_id: 'wa_3', id: 9 },
      ];
      const expected = [
        { source_id: null, id: 1 },
        { source_id: '', id: 2 },
        { id: 3 },
        { source_id: 'wa_1', id: 4 },
        { source_id: 'wa_2', id: 7 },
        { source_id: 'wa_3', id: 9 },
      ];
      expect(filterDuplicateSourceMessages(input)).toEqual(expected);
    });
  });

  describe('#readMessages', () => {
    it('should return read messages if conversation is passed', () => {
      expect(
        getReadMessages(
          conversationData.messages,
          conversationData.agent_last_seen_at
        )
      ).toEqual(readMessagesData);
    });
  });

  describe('#unReadMessages', () => {
    it('should return unread messages if conversation is passed', () => {
      expect(
        getUnreadMessages(
          conversationData.messages,
          conversationData.agent_last_seen_at
        )
      ).toEqual(unReadMessagesData);
    });
  });

  describe('#lastMessage', () => {
    it("should return last activity message if both api and store doesn't have other messages", () => {
      const testConversation = {
        messages: [conversationData.messages[0]],
        last_non_activity_message: null,
      };
      expect(getLastMessage(testConversation)).toEqual(
        testConversation.messages[0]
      );
    });

    it('should return message from store if store has latest message', () => {
      const testConversation = {
        messages: [],
        last_non_activity_message: lastMessageData,
      };
      expect(getLastMessage(testConversation)).toEqual(lastMessageData);
    });

    it('should return last non activity message from store if api value is empty', () => {
      const testConversation = {
        messages: [conversationData.messages[0], conversationData.messages[1]],
        last_non_activity_message: null,
      };
      expect(getLastMessage(testConversation)).toEqual(
        testConversation.messages[1]
      );
    });

    it("should return last non activity message from store if store doesn't have any messages", () => {
      const testConversation = {
        messages: [conversationData.messages[1], conversationData.messages[2]],
        last_non_activity_message: conversationData.messages[0],
      };
      expect(getLastMessage(testConversation)).toEqual(
        testConversation.messages[1]
      );
    });
  });
});
