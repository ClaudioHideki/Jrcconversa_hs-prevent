<script setup>
import { ref, reactive, onMounted, onBeforeUnmount, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import API from 'dashboard/api/smsFluxReports';
import Button from 'dashboard/components-next/button/Button.vue';
import { exportExcel } from './export';

const route = useRoute();
const { t } = useI18n();
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(
    new Date()
  );
const form = reactive({
  start_date: today(),
  end_date: today(),
  inbox_id: '',
  sender: '',
});
const metadata = ref(null);
const loading = ref(false);
const exporting = ref(false);
const progress = ref(0);
const error = ref('');
const success = ref('');
const classInput =
  'mt-1 w-full rounded-lg border border-n-weak bg-n-solid-1 p-2 text-sm text-n-slate-12';
let request;
let revision = 0;

const load = async () => {
  request?.abort();
  revision += 1;
  const current = revision;
  const controller = new AbortController();
  request = controller;
  metadata.value = null;
  form.inbox_id = '';
  form.sender = '';
  error.value = '';
  success.value = '';
  loading.value = true;
  exporting.value = false;
  try {
    const { data } = await API.metadata(controller.signal);
    if (current !== revision) return;
    metadata.value = data;
    form.inbox_id =
      data.inboxes.find(inbox => inbox.name === 'SMS_2')?.id ||
      data.inboxes[0]?.id ||
      '';
  } catch (failure) {
    if (!controller.signal.aborted) error.value = t('SMS_FLUX.ERROR');
  } finally {
    if (current === revision) loading.value = false;
  }
};

const download = async () => {
  if (exporting.value) return;
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const current = revision;
  const filters = {
    inbox_id: form.inbox_id,
    start_date: form.start_date,
    end_date: form.end_date,
  };
  const sender = form.sender.trim();
  exporting.value = true;
  progress.value = 0;
  error.value = '';
  success.value = '';
  try {
    const rows = [];
    const ids = new Set();
    let cursor = { after_id: 0 };
    let complete = false;
    while (!complete) {
      // A batch requires the cursor returned by the previous response.
      // eslint-disable-next-line no-await-in-loop
      const { data } = await API.exportPage(
        { ...filters, ...cursor },
        controller.signal
      );
      if (controller.signal.aborted || current !== revision) return;
      data.rows.forEach(row => {
        if (ids.has(row.id)) throw new Error(t('SMS_FLUX.INCOMPLETE'));
        ids.add(row.id);
        rows.push({
          ...row,
          from: row.direction === 'incoming' ? row.phone : sender,
          to: row.direction === 'incoming' ? sender : row.phone,
        });
      });
      progress.value = rows.length;
      complete = data.complete;
      if (!complete && (!data.next_id || data.next_id <= cursor.after_id))
        throw new Error(t('SMS_FLUX.INCOMPLETE'));
      cursor = { after_id: data.next_id, snapshot_id: data.snapshot_id };
    }
    rows.sort((a, b) => new Date(a.date) - new Date(b.date) || a.id - b.id);
    await exportExcel(
      rows,
      `SMS_Flux_${filters.start_date}_a_${filters.end_date}`,
      controller.signal
    );
    if (controller.signal.aborted || current !== revision) return;
    const sent = rows.filter(row => row.direction === 'outgoing').length;
    success.value = t('SMS_FLUX.SUCCESS', {
      sent,
      received: rows.length - sent,
    });
  } catch (failure) {
    if (!controller.signal.aborted && current === revision)
      error.value = failure.message || t('SMS_FLUX.ERROR');
  } finally {
    if (current === revision) exporting.value = false;
  }
};

onMounted(load);
watch(() => route.params.accountId, load);
onBeforeUnmount(() => {
  revision += 1;
  request?.abort();
});
</script>

<template>
  <main class="h-full overflow-y-auto bg-n-background p-6 text-n-slate-12">
    <section class="mx-auto max-w-2xl">
      <h1 class="text-xl font-semibold">{{ $t('SMS_FLUX.TITLE') }}</h1>
      <p class="mt-2 text-sm text-n-slate-11">
        {{ $t('SMS_FLUX.DESCRIPTION') }}
      </p>
      <p v-if="metadata" class="mt-2 text-sm">{{ metadata.company }}</p>
      <p v-if="loading" class="mt-6" role="status">
        {{ $t('SMS_FLUX.LOADING') }}
      </p>
      <p
        v-if="error"
        role="alert"
        class="mt-4 rounded-lg bg-rose-50 p-4 text-rose-800"
      >
        {{ error }}
      </p>
      <p v-if="metadata && !metadata.inboxes.length" class="mt-6">
        {{ $t('SMS_FLUX.NO_INBOX') }}
      </p>
      <form
        v-if="metadata?.inboxes.length"
        class="mt-6"
        @submit.prevent="download"
      >
        <fieldset
          :disabled="exporting"
          class="grid gap-4 rounded-xl border border-n-weak bg-n-solid-1 p-5"
        >
          <label v-if="metadata.inboxes.length > 1">
            {{ $t('SMS_FLUX.INBOX') }}
            <select v-model="form.inbox_id" :class="classInput" required>
              <option
                v-for="inbox in metadata.inboxes"
                :key="inbox.id"
                :value="inbox.id"
              >
                {{ inbox.name }}
              </option>
            </select>
          </label>
          <p v-else class="text-sm">{{ metadata.inboxes[0].name }}</p>
          <div class="grid gap-4 sm:grid-cols-2">
            <label>
              {{ $t('SMS_FLUX.START') }}
              <input
                v-model="form.start_date"
                type="date"
                :class="classInput"
                :max="form.end_date"
                required
              />
            </label>
            <label>
              {{ $t('SMS_FLUX.END') }}
              <input
                v-model="form.end_date"
                type="date"
                :class="classInput"
                :min="form.start_date"
                required
              />
            </label>
          </div>
          <label>
            {{ $t('SMS_FLUX.SENDER') }}
            <input
              v-model="form.sender"
              inputmode="numeric"
              pattern="[0-9]{10,15}"
              maxlength="15"
              :class="classInput"
            />
          </label>
          <p class="text-xs text-n-slate-11">
            {{ $t('SMS_FLUX.SENDER_HINT') }}
          </p>
          <Button
            type="submit"
            :label="$t('SMS_FLUX.DOWNLOAD')"
            :disabled="exporting"
          />
          <p v-if="exporting" role="status" class="text-sm">
            {{ $t('SMS_FLUX.PROGRESS', { count: progress }) }}
          </p>
        </fieldset>
      </form>
      <p v-if="success" role="status" class="mt-4 text-sm text-emerald-700">
        {{ success }}
      </p>
    </section>
  </main>
</template>
