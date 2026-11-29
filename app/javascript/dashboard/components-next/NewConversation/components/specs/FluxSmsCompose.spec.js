import { shallowMount, flushPromises, config } from '@vue/test-utils';
import { reactive, ref } from 'vue';
import MessageApi from 'dashboard/api/inbox/message';
import Form from '../ComposeNewConversationForm.vue';
import FluxSmsCounter from 'dashboard/components/widgets/conversation/FluxSmsCounter.vue';

vi.mock('dashboard/api/inbox/message', () => ({
  default: { previewNewSms: vi.fn() },
}));
vi.mock('dashboard/composables/useCopilotReply', () => ({
  useCopilotReply: () => ({ isActive: ref(false), reset: vi.fn() }),
}));
vi.mock('dashboard/composables/useKeyboardEvents', () => ({
  useKeyboardEvents: vi.fn(),
}));

describe('New conversation Flux SMS guard', () => {
  const scheduledInboxes = [
    {
      id: 4,
      name: 'SMS_2',
      channelType: 'Channel::Sms',
      provider: 'flux',
      smsScheduledRouting: true,
      sourceId: '+5511999999999',
    },
    {
      id: 6,
      name: 'SMS',
      channelType: 'Channel::TwilioSms',
      medium: 'sms',
      smsScheduledRouting: true,
      sourceId: '+5511999999999',
    },
  ];
  let wrapper;
  let state;
  let flags;
  beforeEach(() => {
    vi.useFakeTimers();
    config.global.plugins[0].global.locale.value = 'pt_BR';
    state = reactive({
      message: '',
      subject: '',
      ccEmails: '',
      bccEmails: '',
      attachedFiles: [],
    });
    flags = reactive({ isCreating: false });
    wrapper = shallowMount(Form, {
      props: {
        accountId: 2,
        availableInboxes: scheduledInboxes,
        selectedContact: { id: 3, name: 'Ana', contactInboxes: [] },
        targetInbox: {
          id: 4,
          channelType: 'Channel::Sms',
          provider: 'flux',
          smsCharacterLimit: 160,
        },
        currentUser: { id: 5, name: 'Agent' },
        contactConversationsUiFlags: flags,
        contactsUiFlags: {},
        formState: state,
        onCreateConversation: () => {
          flags.isCreating = true;
        },
      },
      global: { stubs: { FluxSmsCounter: false } },
    });
  });
  afterEach(() => {
    wrapper.unmount();
    vi.clearAllTimers();
    vi.useRealTimers();
    config.global.plugins[0].global.locale.value = 'en';
  });

  it('selects SMS and hides the Via field without a replacement label', async () => {
    await wrapper.setProps({
      targetInbox: null,
      selectedContact: { id: 3, contactInboxes: scheduledInboxes },
    });
    const selected = wrapper.emitted('updateTargetInbox').at(-1)[0];
    expect(selected.id).toBe(4);
    expect(selected.sourceId).toBe('+5511999999999');
    expect(wrapper.findComponent({ name: 'InboxSelector' }).exists()).toBe(
      false
    );
    expect(wrapper.text()).not.toContain('SMS automático');
    expect(wrapper.text()).not.toContain('SMS_2');
  });

  it('keeps the normal selector when automatic routing is disabled', async () => {
    await wrapper.setProps({
      selectedContact: {
        id: 3,
        contactInboxes: scheduledInboxes.map(inbox => ({
          ...inbox,
          smsScheduledRouting: false,
        })),
      },
    });
    expect(wrapper.findComponent({ name: 'InboxSelector' }).exists()).toBe(
      true
    );
    await wrapper.setProps({
      selectedContact: {
        id: 3,
        contactInboxes: [
          { ...scheduledInboxes[0], smsScheduledRouting: false },
        ],
      },
    });
    expect(wrapper.findComponent({ name: 'InboxSelector' }).exists()).toBe(
      true
    );
    expect(wrapper.emitted('updateTargetInbox')).toBeUndefined();
  });

  it('automatically selects a single permitted scheduled inbox without revealing its peer', async () => {
    await wrapper.setProps({
      targetInbox: null,
      availableInboxes: [scheduledInboxes[1]],
      selectedContact: { id: 3, contactInboxes: [scheduledInboxes[1]] },
    });
    expect(wrapper.findComponent({ name: 'InboxSelector' }).exists()).toBe(
      false
    );
    expect(wrapper.emitted('updateTargetInbox').at(-1)[0].id).toBe(6);
  });

  it('keeps other channels selectable instead of forcing SMS', async () => {
    await wrapper.setProps({
      targetInbox: null,
      selectedContact: {
        id: 3,
        contactInboxes: [
          ...scheduledInboxes,
          { id: 9, name: 'Email', channelType: 'Channel::Email' },
        ],
      },
    });
    expect(wrapper.findComponent({ name: 'InboxSelector' }).exists()).toBe(
      true
    );
    expect(wrapper.emitted('updateTargetInbox')).toBeUndefined();
  });

  it('does not trust contact metadata as permission to select a hidden inbox', async () => {
    await wrapper.setProps({
      targetInbox: null,
      availableInboxes: [scheduledInboxes[1]],
      selectedContact: { id: 3, contactInboxes: scheduledInboxes },
    });
    expect(wrapper.findComponent({ name: 'InboxSelector' }).exists()).toBe(
      true
    );
    expect(wrapper.emitted('updateTargetInbox')).toBeUndefined();
    await wrapper.setProps({ availableInboxes: scheduledInboxes });
    expect(wrapper.findComponent({ name: 'InboxSelector' }).exists()).toBe(
      false
    );
    expect(wrapper.emitted('updateTargetInbox').at(-1)[0].id).toBe(4);
  });

  it('refreshes the destination on contact changes while preserving the draft', async () => {
    state.message = 'Rascunho preservado';
    await wrapper.setProps({
      targetInbox: null,
      selectedContact: { id: 3, contactInboxes: scheduledInboxes },
    });
    await wrapper.setProps({
      targetInbox: wrapper.emitted('updateTargetInbox').at(-1)[0],
    });
    await wrapper.setProps({
      selectedContact: {
        id: 8,
        contactInboxes: scheduledInboxes.map(inbox => ({
          ...inbox,
          sourceId: '+5521999999999',
        })),
      },
    });
    const selected = wrapper.emitted('updateTargetInbox').at(-1)[0];
    expect(selected.sourceId).toBe('+5521999999999');
    expect(state.message).toBe('Rascunho preservado');
    await wrapper.setProps({
      selectedContact: { id: 9, contactInboxes: [] },
    });
    expect(wrapper.emitted('updateTargetInbox').at(-1)[0]).toBeNull();
    expect(state.message).toBe('Rascunho preservado');
  });

  it.each(['isCreatingContact', 'isFetchingInboxes'])(
    'blocks sending while %s is pending',
    async pendingFlag => {
      MessageApi.previewNewSms.mockResolvedValue({
        data: { length: 3, limit: 160, excess: 0, empty: false, valid: true },
      });
      state.message = 'Olá';
      await vi.advanceTimersByTimeAsync(200);
      await wrapper.setProps({ [pendingFlag]: true });
      const buttons = wrapper.findComponent({ name: 'ActionButtons' });
      expect(buttons.props('disableSendButton')).toBe(true);
      buttons.vm.$emit('sendMessage');
      await flushPromises();
      expect(wrapper.emitted('createConversation')).toBeUndefined();
      await wrapper.setProps({ [pendingFlag]: false });
      expect(buttons.props('disableSendButton')).toBe(false);
    }
  );

  it.each([159, 160, 161])(
    'guards the %i boundary without changing the draft',
    async length => {
      MessageApi.previewNewSms.mockResolvedValue({
        data: {
          length,
          limit: 160,
          excess: Math.max(length - 160, 0),
          empty: false,
          valid: length <= 160,
        },
      });
      state.message = '😀'.repeat(length);
      await vi.advanceTimersByTimeAsync(200);
      const buttons = wrapper.findComponent({ name: 'ActionButtons' });
      expect(buttons.props('disableSendButton')).toBe(length > 160);
      expect(wrapper.get('[data-testid="flux-sms-counter"]').text()).toContain(
        `${length} / 160`
      );
      buttons.vm.$emit('sendMessage');
      await flushPromises();
      expect(wrapper.emitted('createConversation')?.length || 0).toBe(
        length <= 160 ? 1 : 0
      );
      expect(state.message).toBe('😀'.repeat(length));
    }
  );

  it('blocks direct send events while checking and after preview failure; retry preserves Liquid', async () => {
    MessageApi.previewNewSms.mockRejectedValueOnce(new Error('offline'));
    state.message = '{{contact.name}}';
    await wrapper.vm.$nextTick();
    const buttons = wrapper.findComponent({ name: 'ActionButtons' });
    buttons.vm.$emit('sendMessage');
    await flushPromises();
    expect(wrapper.emitted('createConversation')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    buttons.vm.$emit('sendMessage');
    await flushPromises();
    expect(wrapper.emitted('createConversation')).toBeUndefined();
    expect(state.message).toBe('{{contact.name}}');
    MessageApi.previewNewSms.mockResolvedValueOnce({
      data: { length: 3, limit: 160, excess: 0, empty: false, valid: true },
    });
    await wrapper.getComponent(FluxSmsCounter).find('button').trigger('click');
    await vi.advanceTimersByTimeAsync(0);
    expect(buttons.props('disableSendButton')).toBe(false);
  });

  it('rejects a previously valid count immediately when the contact context changes', async () => {
    MessageApi.previewNewSms.mockResolvedValue({
      data: { length: 3, limit: 160, excess: 0, empty: false, valid: true },
    });
    state.message = '{{contact.name}}';
    await vi.advanceTimersByTimeAsync(200);
    await wrapper.setProps({
      selectedContact: { id: 9, name: 'Long name', contactInboxes: [] },
    });
    wrapper.findComponent({ name: 'ActionButtons' }).vm.$emit('sendMessage');
    await flushPromises();
    expect(wrapper.emitted('createConversation')).toBeUndefined();
    expect(state.message).toBe('{{contact.name}}');
  });

  it('blocks duplicate send events while creation is pending', async () => {
    MessageApi.previewNewSms.mockResolvedValue({
      data: { length: 3, limit: 160, excess: 0, empty: false, valid: true },
    });
    state.message = 'SMS';
    await vi.advanceTimersByTimeAsync(200);
    const buttons = wrapper.findComponent({ name: 'ActionButtons' });
    buttons.vm.$emit('sendMessage');
    buttons.vm.$emit('sendMessage');
    await flushPromises();
    expect(wrapper.emitted('createConversation')).toHaveLength(1);
    expect(state.message).toBe('SMS');
  });

  it('revalidates the unchanged source text after an API refusal revision', async () => {
    MessageApi.previewNewSms.mockResolvedValueOnce({
      data: { length: 3, limit: 160, excess: 0, empty: false, valid: true },
    });
    state.message = '{{contact.name}}';
    await vi.advanceTimersByTimeAsync(200);
    MessageApi.previewNewSms.mockResolvedValueOnce({
      data: { length: 161, limit: 160, excess: 1, empty: false, valid: false },
    });
    await wrapper.setProps({ smsPreviewRevision: 1 });
    expect(
      wrapper
        .findComponent({ name: 'ActionButtons' })
        .props('disableSendButton')
    ).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(wrapper.text()).toContain('161 / 160');
    expect(
      wrapper
        .findComponent({ name: 'ActionButtons' })
        .props('disableSendButton')
    ).toBe(true);
    expect(state.message).toBe('{{contact.name}}');
  });

  it('preserves Carta 1280 and hides the Flux guard for other channels', async () => {
    await wrapper.setProps({
      targetInbox: {
        id: 4,
        channelType: 'Channel::Sms',
        provider: 'flux',
        smsCharacterLimit: 1280,
      },
    });
    MessageApi.previewNewSms.mockResolvedValue({
      data: { length: 1280, limit: 1280, excess: 0, empty: false, valid: true },
    });
    state.message = 'a'.repeat(1280);
    await vi.advanceTimersByTimeAsync(200);
    expect(
      wrapper
        .findComponent({ name: 'ActionButtons' })
        .props('disableSendButton')
    ).toBe(false);
    expect(wrapper.text()).toContain('1280 / 1280');
    await wrapper.setProps({
      targetInbox: { id: 7, channelType: 'Channel::Email' },
    });
    expect(wrapper.findComponent(FluxSmsCounter).exists()).toBe(false);
    expect(
      wrapper
        .findComponent({ name: 'ActionButtons' })
        .props('disableSendButton')
    ).toBe(false);
  });
});
