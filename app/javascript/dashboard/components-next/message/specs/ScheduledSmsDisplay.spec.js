import { mount } from '@vue/test-utils';
import { ref } from 'vue';
import MessageList from '../MessageList.vue';
import CardMessagePreview from '../../Conversation/ConversationCard/CardMessagePreview.vue';
import CardMessagePreviewWithMeta from '../../Conversation/ConversationCard/CardMessagePreviewWithMeta.vue';

vi.mock('dashboard/composables/store.js', () => ({
  useMapGetter: () => ref({}),
}));

const origin = {
  id: 100,
  message_type: 1,
  source_id: 'sms-scheduled-101',
  content: 'Internal copy only',
  content_attributes: {
    sms_scheduled_route: { message_id: 101, state: 'accepted' },
  },
};
const sent = {
  id: 101,
  message_type: 1,
  source_id: 'SM-provider',
  content: 'Actual provider message',
  content_attributes: { sms_scheduled_origin_id: 100 },
};

describe('Scheduled SMS display', () => {
  it('renders only the provider record while retaining all records in the input', async () => {
    const messages = [origin, sent];
    const wrapper = mount(MessageList, {
      props: { messages, currentUserId: 1 },
      global: {
        stubs: {
          Message: { props: ['content'], template: '<li>{{ content }}</li>' },
        },
      },
    });
    expect(wrapper.text()).not.toContain(origin.content);
    expect(wrapper.text()).toContain(sent.content);
    expect(messages).toHaveLength(2);
    await wrapper.setProps({
      messages: [{ ...origin, source_id: null, content_attributes: {} }],
    });
    expect(wrapper.text()).toContain(origin.content);
  });

  it.each([CardMessagePreview, CardMessagePreviewWithMeta])(
    'does not repeat routing copies in inbox view previews',
    component => {
      const wrapper = mount(component, {
        props: {
          conversation: {
            labels: [],
            lastNonActivityMessage: {
              content: origin.content,
              sourceId: origin.source_id,
              contentAttributes: { smsScheduledRoute: { messageId: 101 } },
            },
          },
          accountLabels: [],
          contact: {},
        },
        global: {
          stubs: { Avatar: true, CardLabels: true, SLACardLabel: true },
        },
      });
      expect(wrapper.text()).not.toContain(origin.content);
    }
  );
});
