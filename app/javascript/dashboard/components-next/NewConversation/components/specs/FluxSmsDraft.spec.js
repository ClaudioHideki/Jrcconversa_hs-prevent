import { shallowMount, flushPromises } from '@vue/test-utils';
import { createStore } from 'vuex';
import { reactive } from 'vue';
import ComposeConversation from '../../ComposeConversation.vue';
import {
  createNewContact,
  fetchContactableInboxes,
} from '../../helpers/composeConversationHelper';

vi.mock('dashboard/composables', () => ({ useAlert: vi.fn() }));
vi.mock('dashboard/composables/useUISettings', () => ({
  useUISettings: () => ({ fetchSignatureFlagFromUISettings: () => false }),
}));
vi.mock(
  'dashboard/components-next/NewConversation/helpers/composeConversationHelper',
  () => ({
    createContactSearcher: () => vi.fn(),
    createNewContact: vi.fn(),
    fetchContactableInboxes: vi.fn().mockResolvedValue([]),
    processContactableInboxes: () => [],
    mergeInboxDetails: inboxes => inboxes,
  })
);

describe('New Flux conversation draft lifecycle', () => {
  let wrapper;
  let create;
  let form;
  let draft;
  beforeEach(async () => {
    fetchContactableInboxes.mockReset().mockResolvedValue([]);
    createNewContact.mockReset();
    const flags = reactive({ isCreating: false });
    create = vi.fn();
    const store = createStore({
      getters: {
        'contacts/getContactById': () => () => null,
        'contacts/getUIFlags': () => ({}),
        getCurrentUser: () => ({ id: 5 }),
        getCurrentAccountId: () => 2,
        'globalConfig/get': () => ({}),
        'contactConversations/getUIFlags': () => flags,
        getMessageSignature: () => '',
        'inboxes/getInboxes': () => [],
      },
      actions: {
        'contactConversations/create': async (_, payload) => {
          flags.isCreating = true;
          try {
            return await create(payload);
          } finally {
            flags.isCreating = false;
          }
        },
      },
    });
    wrapper = shallowMount(ComposeConversation, {
      global: {
        plugins: [store],
        stubs: {
          Popover: {
            template: '<div><slot name="content" /></div>',
            methods: { hide: vi.fn() },
          },
        },
      },
    });
    form = wrapper.findComponent({ name: 'ComposeNewConversationForm' });
    form.vm.$emit('updateTargetInbox', {
      id: 4,
      channelType: 'Channel::Sms',
      provider: 'flux',
    });
    form.vm.$emit('updateSelectedContact', { id: 3, name: 'Ana' });
    await flushPromises();
    draft = form.props('formState');
    draft.message = '{{contact.name}}';
  });
  afterEach(() => wrapper.unmount());

  it('keeps the latest contact destination when inbox responses arrive out of order', async () => {
    let resolveA;
    let resolveB;
    fetchContactableInboxes
      .mockReturnValueOnce(
        new Promise(resolve => {
          resolveA = resolve;
        })
      )
      .mockReturnValueOnce(
        new Promise(resolve => {
          resolveB = resolve;
        })
      );
    form.vm.$emit('updateSelectedContact', { id: 31, name: 'A' });
    form.vm.$emit('updateSelectedContact', { id: 32, name: 'B' });
    const destination = [{ id: 4, sourceId: '+5521999999999' }];
    resolveB(destination);
    await flushPromises();
    resolveA([{ id: 4, sourceId: '+5511999999999' }]);
    await flushPromises();
    expect(form.props('selectedContact').id).toBe(32);
    expect(form.props('selectedContact').contactInboxes).toEqual(destination);
    expect(draft.message).toBe('{{contact.name}}');
  });

  it('does not clear the current loading state when an older request fails', async () => {
    let rejectA;
    let resolveB;
    fetchContactableInboxes
      .mockReturnValueOnce(
        new Promise((resolve, reject) => {
          rejectA = reject;
        })
      )
      .mockReturnValueOnce(
        new Promise(resolve => {
          resolveB = resolve;
        })
      );
    form.vm.$emit('updateSelectedContact', { id: 31, name: 'A' });
    form.vm.$emit('updateSelectedContact', { id: 32, name: 'B' });
    rejectA(new Error('Stale failure'));
    await flushPromises();
    expect(form.props('isFetchingInboxes')).toBe(true);
    resolveB([]);
    await flushPromises();
    expect(form.props('isFetchingInboxes')).toBe(false);
    expect(form.props('selectedContact').id).toBe(32);
  });

  it('ignores inbox responses after the selected contact is cleared', async () => {
    let resolve;
    fetchContactableInboxes.mockReturnValueOnce(
      new Promise(done => {
        resolve = done;
      })
    );
    form.vm.$emit('updateSelectedContact', { id: 31, name: 'A' });
    form.vm.$emit('clearSelectedContact');
    resolve([{ id: 4, sourceId: '+5511999999999' }]);
    await flushPromises();
    expect(form.props('selectedContact')).toBeNull();
    expect(form.props('targetInbox')).toBeNull();
    expect(form.props('isFetchingInboxes')).toBe(false);
  });

  it('does not replace a newer selection when contact creation finishes late', async () => {
    let resolve;
    createNewContact.mockReturnValueOnce(
      new Promise(done => {
        resolve = done;
      })
    );
    form.vm.$emit('updateSelectedContact', {
      action: 'create',
      value: '+5511999999999',
    });
    form.vm.$emit('updateSelectedContact', { id: 32, name: 'B' });
    await flushPromises();
    resolve({ id: 31, name: 'A' });
    await flushPromises();
    expect(form.props('selectedContact').id).toBe(32);
    expect(form.props('isCreatingContact')).toBe(false);
    expect(draft.message).toBe('{{contact.name}}');
  });

  it.each([422, 429, 500, 'network'])(
    'preserves Liquid and form content after %s',
    async status => {
      create.mockRejectedValue({
        response: status === 'network' ? undefined : { status },
      });
      form.vm.$emit('createConversation', {
        payload: { message: { content: draft.message } },
        isFromWhatsApp: false,
      });
      await flushPromises();
      expect(draft.message).toBe('{{contact.name}}');
      expect(form.props('selectedContact').id).toBe(3);
      expect(form.props('targetInbox').id).toBe(4);
      expect(form.props('smsPreviewRevision')).toBe(1);
    }
  );

  it('clears only after confirmed success', async () => {
    let resolve;
    create.mockReturnValue(
      new Promise(done => {
        resolve = done;
      })
    );
    form.vm.$emit('createConversation', {
      payload: { message: { content: draft.message } },
      isFromWhatsApp: false,
    });
    await wrapper.vm.$nextTick();
    expect(draft.message).toBe('{{contact.name}}');
    resolve({ account_id: 2, id: 9 });
    await flushPromises();
    expect(draft.message).toBe('');
  });

  it('preserves new text typed while an earlier Flux creation succeeds', async () => {
    let resolve;
    create.mockReturnValue(
      new Promise(done => {
        resolve = done;
      })
    );
    form.vm.$emit('createConversation', {
      payload: { message: { content: draft.message } },
      isFromWhatsApp: false,
    });
    await wrapper.vm.$nextTick();
    draft.message = 'Rascunho novo enquanto envia';
    resolve({ account_id: 2, id: 9 });
    await flushPromises();
    expect(draft.message).toBe('Rascunho novo enquanto envia');
  });

  it('does not create twice while the HTTP request is pending', async () => {
    let resolve;
    create.mockReturnValue(
      new Promise(done => {
        resolve = done;
      })
    );
    form.vm.$emit('createConversation', {
      payload: { message: { content: draft.message } },
      isFromWhatsApp: false,
    });
    form.vm.$emit('createConversation', {
      payload: { message: { content: draft.message } },
      isFromWhatsApp: false,
    });
    expect(create).toHaveBeenCalledTimes(1);
    resolve({ account_id: 2, id: 9 });
    await flushPromises();
  });

  it('does not clear a different target inbox when the earlier request succeeds', async () => {
    let resolve;
    create.mockReturnValue(
      new Promise(done => {
        resolve = done;
      })
    );
    form.vm.$emit('createConversation', {
      payload: { message: { content: draft.message } },
      isFromWhatsApp: false,
    });
    form.vm.$emit('updateTargetInbox', {
      id: 8,
      channelType: 'Channel::Sms',
      provider: 'flux',
    });
    resolve({ account_id: 2, id: 9 });
    await flushPromises();
    expect(draft.message).toBe('{{contact.name}}');
    expect(form.props('targetInbox').id).toBe(8);
  });
});
