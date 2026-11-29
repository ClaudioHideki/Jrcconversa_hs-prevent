const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.JRC_PLAYWRIGHT_MODULE);
const out = path.resolve('tmp/ci-evidence');
const fixture = JSON.parse(fs.readFileSync(path.join(out, 'browser-fixtures.json'), 'utf8'));
const origin = 'http://127.0.0.1:18417';
const results = [], errors = [], editorActions = [], previews = [];
let page, context;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check, description) {
  for (let i = 0; i < 160; i++) { if (await check()) return; await sleep(100); }
  throw new Error(`Timed out: ${description}`);
}
async function clearEditor(editor) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await editor.click();
    await editor.press('Control+Home');
    await editor.press('Control+Shift+End');
    await sleep(100);
    const selected = await editor.evaluate(node => ({
      beforeLength: node.innerText.length,
      selectedLength: window.getSelection().toString().length,
      focused: document.activeElement === node,
    }));
    await editor.press('Backspace');
    await sleep(100);
    const afterLength = await editor.innerText().then(text => text.length);
    editorActions.push({ attempt, ...selected, afterLength });
    if (afterLength <= 1) return;
  }
}
async function setMessage(editor, counter, text) {
  await clearEditor(editor);
  await waitFor(async () => (await counter.innerText()).includes('0 / 160'), 'empty counter');
  const responsePromise = page.waitForResponse(response => response.url().endsWith('/sms_preview') && response.request().method() === 'POST' && response.request().postDataJSON().content === text);
  if (text.includes('{{')) {
    await page.evaluate(value => navigator.clipboard.writeText(value), text);
    await editor.press('Control+V');
  } else {
    await editor.fill(text);
  }
  const response = await responsePromise;
  assert.equal(response.status(), 200);
  const result = await response.json();
  await waitFor(async () => result.reason ? (await counter.innerText()).includes('Não é possível confirmar') : (await counter.innerText()).includes(`${result.length} / ${result.limit}`), 'server preview');
  return response.request().postDataJSON().content;
}
async function test(name, fn) {
  try {
    await fn();
    results.push({ name, status: 'PASS' });
    console.log(`PASS: ${name}`);
  } catch (error) {
    results.push({ name, status: 'FAIL', error: error.stack });
    console.error(`FAIL: ${name}: ${error.message}`);
    await page.screenshot({ path: path.join(out, `browser-failed-case-${results.length}.png`), fullPage: true }).catch(() => {});
  }
}
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.JRC_CHROME_PATH, headless: true, args: ['--no-sandbox'] });
  try {
    context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'pt-BR' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'));
    page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', async response => {
      if (!response.url().endsWith('/sms_preview') || response.request().method() !== 'POST') return;
      try { previews.push({ source: response.request().postDataJSON().content, status: response.status(), result: await response.json() }); }
      catch { previews.push({ status: response.status(), invalidPreviewResponse: true }); }
    });
    await page.goto(`${origin}/app/login`, { waitUntil: 'networkidle' });
    await page.getByTestId('email_input').fill('browser@example.invalid');
    await page.getByTestId('password_input').fill('Isolated-browser-only-2026!');
    await page.getByTestId('submit_button').click();
    await page.waitForURL(url => !url.pathname.includes('/login'));
    const conversation = fixture.conversations[0];
    await page.goto(`${origin}/app/accounts/${fixture.account_id}/inbox/${fixture.inbox_id}/conversations/${conversation.display_id}`, { waitUntil: 'networkidle' });
    let editor = page.locator('[contenteditable="true"].ProseMirror');
    let counter = page.getByTestId('flux-sms-counter');
    let send = page.getByRole('button', { name: /^Enviar SMS/ });
    await counter.waitFor();
    for (const length of [159, 160, 161]) {
      await test(`Reply ${length}`, async () => {
        await setMessage(editor, counter, 'a'.repeat(length));
        assert.ok((await counter.innerText()).includes(`${length} / 160`));
        assert.equal(await send.isDisabled(), length > 160);
      });
    }
    await page.screenshot({ path: path.join(out, 'browser-reply-161.png'), fullPage: true });
    await test('Reply Liquid expands to 161', async () => {
      await setMessage(editor, counter, '{{contact.name}}');
      assert.ok((await counter.innerText()).includes('161 / 160'));
      assert.equal(await send.isDisabled(), true);
    });
    let sends = 0;
    let failure = 422;
    await context.route('**/conversations/*/messages', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      sends++;
      await sleep(400);
      return failure === 'network' ? route.abort('failed') : route.fulfill({ status: failure, contentType: 'application/json', body: '{"error":"Isolated rejection"}' });
    });
    await test('Reply invalid shortcuts never call sending API', async () => {
      await editor.press('Enter'); await editor.press('Control+Enter'); await sleep(400);
      assert.equal(sends, 0);
    });
    for (const code of [422, 429, 500, 'network']) {
      await test(`Reply draft survives ${code}`, async () => {
        failure = code;
        const source = await setMessage(editor, counter, 'Olá {{agent.name}}');
        const refreshPromise = page.waitForResponse(response => response.url().endsWith('/sms_preview') && response.request().method() === 'POST');
        await send.click();
        const refresh = await refreshPromise;
        assert.equal(refresh.request().postDataJSON().content, source);
        await waitFor(async () => !(await send.isDisabled()), 'failed request released');
      });
    }
    for (const state of ['EM ANALISE', 'ACEITA', 'ENVIADA']) {
      await test(`Isolated callback shows ${state} without delivery checks`, async () => {
        const bubble = page.locator(`#message${fixture.delivery_id}`);
        const event = { telefone: '5511999999999', id: '991234567', idParceiro: fixture.source_id,
          data: new Date().toISOString(), status: state, token: fixture.callback_token };
        const data = state === 'EM ANALISE' ? [event, {
          telefone: '5511999999999', id: '998765432', idParceiro: fixture.other.source_id,
          data: new Date().toISOString(), status: state, token: fixture.other.callback_token,
        }] : { mensagens: [event] };
        const response = await context.request.post(`${origin}/f?t=obsolete-test-token`, { data });
        assert.equal(response.status(), 200);
        assert.equal(await response.text(), 'OK');
        assert.equal(await bubble.getByTestId('flux-delivery-label').count(), 0);
        assert.equal(await bubble.locator('.i-lucide-check').count(), 1);
        assert.equal(await bubble.locator('.i-lucide-check-check').count(), 0);
        if (state === 'EM ANALISE') await page.screenshot({ path: path.join(out, 'browser-flux-analysis.png'), fullPage: true });
      });
    }
    await test('Mixed callback with an unknown token is rejected before any state update', async () => {
      const response = await context.request.post(`${origin}/f`, { data: [
        { telefone: '5511999999999', id: '991234567', idParceiro: fixture.source_id,
          data: new Date().toISOString(), status: 'ENTREGUE', token: fixture.callback_token },
        { token: 'unknown-isolated-token', status: 'ENTREGUE' },
      ] });
      assert.equal(response.status(), 401);
      const bubble = page.locator(`#message${fixture.delivery_id}`);
      assert.equal(await bubble.getByTestId('flux-delivery-label').count(), 0);
      assert.equal(await bubble.locator('.i-lucide-check-check').count(), 0);
    });
    await test('Mixed callback does not grant access to the other account', async () => {
      const response = await context.request.get(`${origin}/api/v1/accounts/${fixture.other.account_id}/conversations/${fixture.other.display_id}/messages`);
      assert.ok([401, 403, 404].includes(response.status()));
    });
    for (const rejection of fixture.rejections) {
      await test(`Isolated callback displays ${rejection.status} as failure`, async () => {
        const bubble = page.locator(`#message${rejection.id}`);
        const response = await context.request.post(`${origin}/f?t=${fixture.callback_token}`, { data: { mensagens: [{
          telefone: '5511999999999', id: `992${rejection.id}`, idParceiro: rejection.source_id,
          data: new Date().toISOString(), status: rejection.status,
        }] } });
        assert.equal(response.status(), 200);
        assert.equal(await response.text(), 'OK');
        const reason = rejection.status === 'BLOQUEADA' ? 'Mensagem bloqueada.' : 'Mensagem não entregue.';
        await waitFor(async () => (await bubble.innerText()).includes(`Falhou — ${reason}`), 'provider failure label');
        assert.equal(await bubble.locator('.i-lucide-check-check').count(), 0);
      });
    }
    await test('Actual isolated DLR updates database and UI to two checks', async () => {
      const bubble = page.locator(`#message${fixture.delivery_id}`);
      assert.equal(await bubble.locator('.i-lucide-check').count(), 1);
      await bubble.locator('.i-lucide-check').hover();
      await waitFor(async () => (await page.locator('body').innerText()).includes('Aguardando confirmação de entrega'), 'exact tooltip');
      const response = await context.request.post(`${origin}/f`, { data: {
        telefone: '5511999999999', id: '991234567', idParceiro: fixture.source_id,
        data: new Date().toISOString(), status: 'ENTREGUE', token: fixture.callback_token, codStatus: '120', operadora: 'TEST',
      } });
      assert.equal(response.status(), 200);
      assert.equal(await response.text(), 'OK');
      await waitFor(async () => (await bubble.locator('.i-lucide-check-check').count()) === 1, 'real isolated ActionCable delivered');
      assert.equal(await bubble.getByTestId('flux-delivery-label').innerText(), 'Entregue');
    });
    await page.screenshot({ path: path.join(out, 'browser-delivered.png'), fullPage: true });
    await test('A to B to A navigation keeps the document and history', async () => {
      const epoch = await page.evaluate(() => performance.timeOrigin);
      const b = fixture.conversations[1];
      await page.getByText(b.name, { exact: true }).first().click();
      await page.waitForURL(url => url.pathname.endsWith(`/conversations/${b.display_id}`));
      await page.getByText(new RegExp(`^${conversation.name}$`, 'i')).first().click();
      await page.waitForURL(url => url.pathname.endsWith(`/conversations/${conversation.display_id}`));
      assert.equal(await page.evaluate(() => performance.timeOrigin), epoch);
      assert.ok((await page.locator('body').innerText()).includes(conversation.history));
    });
    await page.locator('button:has(.i-lucide-pen-line)').first().click();
    let popup = page.getByTestId('compose-conversation-form');
    await popup.waitFor();
    await popup.getByPlaceholder(/Digite pelo menos/).fill('aaaa');
    await popup.getByRole('button').filter({ hasText: conversation.name }).first().click();
    await popup.getByRole('button', { name: /SMS_2 Teste Isolado/ }).click();
    editor = popup.locator('[contenteditable="true"]').first();
    counter = popup.getByTestId('flux-sms-counter');
    send = popup.getByRole('button', { name: /^Enviar/ });
    let newSends = 0;
    await context.route('**/conversations', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      newSends++;
      await sleep(400);
      return failure === 'network' ? route.abort('failed') : route.fulfill({ status: failure, contentType: 'application/json', body: '{"error":"Isolated rejection"}' });
    });
    for (const length of [159, 160, 161]) {
      await test(`New conversation ${length}`, async () => {
        await setMessage(editor, counter, 'a'.repeat(length));
        assert.ok((await counter.innerText()).includes(`${length} / 160`));
        assert.equal(await send.isDisabled(), length > 160);
      });
    }
    await test('New conversation invalid shortcuts never send', async () => {
      await editor.press('Enter'); await editor.press('Control+Enter'); await sleep(400);
      assert.equal(newSends, 0);
    });
    await test('New conversation Liquid expands to 161', async () => {
      await setMessage(editor, counter, '{{contact.name}}');
      assert.ok((await counter.innerText()).includes('161 / 160'));
      assert.equal(await send.isDisabled(), true);
    });
    await page.screenshot({ path: path.join(out, 'browser-compose-liquid.png'), fullPage: true });
    await test('Future conversation ID has no approximate count', async () => {
      await setMessage(editor, counter, '{{conversation.id}}');
      assert.ok(!(await counter.innerText()).includes(' / '));
      assert.equal(await send.isDisabled(), true);
    });
    for (const code of [422, 429, 500, 'network']) {
      await test(`New conversation preserves draft after ${code}`, async () => {
        failure = code;
        const source = await setMessage(editor, counter, 'Olá {{agent.name}}');
        const before = newSends;
        const refreshPromise = page.waitForResponse(response => response.url().endsWith('/sms_preview') && response.request().method() === 'POST');
        await send.click();
        await editor.press('Control+Enter');
        const refresh = await refreshPromise;
        assert.equal(refresh.request().postDataJSON().content, source);
        await waitFor(async () => !(await send.isDisabled()), 'creation error released');
        assert.equal(newSends, before + 1);
      });
    }
    await test('New conversation preserves edits made before an earlier HTTP success', async () => {
      await context.unroute('**/conversations');
      await context.route('**/conversations', async route => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch({ maxRedirects: 0 });
        await sleep(900);
        return route.fulfill({ response });
      });
      await setMessage(editor, counter, 'Primeiro texto fictício');
      const responsePromise = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/conversations') && response.request().method() === 'POST');
      await send.click();
      await clearEditor(editor);
      await editor.fill('Rascunho novo enquanto envia');
      const response = await responsePromise;
      assert.ok(response.status() >= 200 && response.status() < 300);
      await waitFor(async () => !(await send.isDisabled()), 'creation completed with a new draft');
      assert.equal(await popup.isVisible(), true);
      assert.ok((await editor.innerText()).includes('Rascunho novo enquanto envia'));
    });
    await test('New conversation clears only after actual isolated HTTP success', async () => {
      await context.unroute('**/conversations');
      await setMessage(editor, counter, 'Sucesso fictício sem envio ao provedor');
      const responsePromise = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/conversations') && response.request().method() === 'POST');
      await send.click();
      const response = await responsePromise;
      assert.ok(response.status() >= 200 && response.status() < 300);
      await popup.waitFor({ state: 'hidden' });
    });
    // The paired-inbox contract uses a fresh profile so the earlier single-inbox
    // IndexedDB cache cannot replace the mocked authorized inbox response.
    await context.close();
    context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'pt-BR' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'));
    page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/inboxes', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch({ maxRedirects: 0 });
      const body = await response.json();
      const flux = body.payload.find(item => item.id === fixture.inbox_id);
      assert.ok(flux, 'The real authorized Flux inbox must remain available');
      body.payload = [
        { ...flux, sms_scheduled_routing: true },
        { ...flux, id: 900001, name: 'Synthetic technical SMS',
          channel_type: 'Channel::TwilioSms', medium: 'sms', sms_scheduled_routing: true },
      ];
      return route.fulfill({ response, json: body });
    });
    await context.route('**/contactable_inboxes', async route => {
      const response = await route.fetch({ maxRedirects: 0 });
      const body = await response.json();
      const flux = body.payload.find(item => item.inbox.id === fixture.inbox_id);
      assert.ok(flux, 'The real authorized Flux inbox must remain available');
      body.payload = [
        { ...flux, inbox: { ...flux.inbox, sms_scheduled_routing: true } },
        { source_id: flux.source_id, inbox: {
          id: 900001, name: 'Synthetic technical SMS', channel_type: 'Channel::TwilioSms',
          medium: 'sms', sms_scheduled_routing: true,
        } },
      ];
      return route.fulfill({ response, json: body });
    });
    await test('Scheduled pair hides Via and technical inbox labels without a replacement', async () => {
      await page.goto(`${origin}/app/login`, { waitUntil: 'networkidle' });
      await page.getByTestId('email_input').fill('browser@example.invalid');
      await page.getByTestId('password_input').fill('Isolated-browser-only-2026!');
      await page.getByTestId('submit_button').click();
      await page.waitForURL(url => !url.pathname.includes('/login'));
      await page.goto(`${origin}/app/accounts/${fixture.account_id}/inbox/${fixture.inbox_id}/conversations/${conversation.display_id}`, { waitUntil: 'networkidle' });
      popup = page.getByTestId('compose-conversation-form');
      await page.locator('button:has(.i-lucide-pen-line)').first().click();
      await popup.waitFor();
      await popup.getByPlaceholder(/Digite pelo menos/).fill('aaaa');
      await popup.getByRole('button').filter({ hasText: conversation.name }).first().click();
      counter = popup.getByTestId('flux-sms-counter');
      await counter.waitFor();
      assert.equal(await popup.getByText(/^Via:$/).count(), 0);
      assert.ok(!(await popup.innerText()).includes('SMS automático'));
      assert.ok(!(await popup.innerText()).includes('Synthetic technical SMS'));
      assert.ok(!(await popup.innerText()).includes('SMS_2 Teste Isolado'));
      await page.screenshot({ path: path.join(out, 'browser-sms-selector-hidden-light.png'), fullPage: true });
    });
    await test('Automatically selected SMS keeps exact preview and send limits', async () => {
      editor = popup.locator('[contenteditable="true"]').first();
      send = popup.getByRole('button', { name: /^Enviar/ });
      await setMessage(editor, counter, 'a'.repeat(160));
      assert.equal(await send.isDisabled(), false);
      await setMessage(editor, counter, 'a'.repeat(161));
      assert.equal(await send.isDisabled(), true);
      await page.evaluate(() => document.documentElement.classList.add('dark'));
      await page.screenshot({ path: path.join(out, 'browser-sms-selector-hidden-dark.png'), fullPage: true });
    });
    await test('Only the actual provider SMS is visible; routing copy stays hidden', async () => {
      await context.route('**/messages**', async route => {
        if (route.request().method() !== 'GET' || !new URL(route.request().url()).pathname.endsWith('/messages')) return route.continue();
        const response = await route.fetch({ maxRedirects: 0 });
        const body = await response.json();
        const sample = body.payload.find(item => item.message_type === 1);
        assert.ok(sample, 'A real isolated outgoing fixture must exist');
        body.payload.push(
          { ...sample, id: 900101, content: 'INTERNAL_ROUTING_COPY_ONLY',
            source_id: 'sms-scheduled-900102', status: 'delivered',
            content_attributes: { sms_scheduled_route: { message_id: 900102, state: 'delivered' } } },
          { ...sample, id: 900102, content: 'ACTUAL_PROVIDER_SMS_ONLY',
            source_id: 'SM-isolated-provider', status: 'delivered',
            content_attributes: { sms_scheduled_origin_id: 900101 } },
        );
        return route.fulfill({ response, json: body });
      });
      await page.goto(`${origin}/app/accounts/${fixture.account_id}/inbox/${fixture.inbox_id}/conversations/${conversation.display_id}`, { waitUntil: 'networkidle' });
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByText('ACTUAL_PROVIDER_SMS_ONLY', { exact: true }).waitFor();
      assert.equal(await page.getByText('INTERNAL_ROUTING_COPY_ONLY', { exact: true }).count(), 0);
      await page.screenshot({ path: path.join(out, 'browser-sms-provider-only.png'), fullPage: true });
    });
    assert.deepEqual(errors, []);
    assert.equal(results.filter(result => result.status === 'FAIL').length, 0, 'Every browser scenario must pass');
  } catch (error) {
    results.push({ name: 'Browser suite', status: 'FAIL', error: error.stack });
    if (page) {
      await page.screenshot({ path: path.join(out, 'browser-failure.png'), fullPage: true }).catch(() => {});
      fs.writeFileSync(path.join(out, 'browser-failure-dom.txt'), await page.locator('body').innerText().catch(() => 'unavailable'));
      const debug = await page.evaluate(() => {
        const app = document.querySelector('[data-v-app]')?.__vue_app__;
        const stack = [app?._container?._vnode];
        const seen = new Set();
        while (stack.length) {
          const node = stack.pop();
          if (!node || seen.has(node)) continue;
          seen.add(node);
          if (node.component) {
            const vm = node.component.proxy;
            if (typeof vm?.confirmOnSendReply === 'function') {
              const validation = vm.fluxSmsValidation;
              return {
                messageLength: Array.from(vm.message || '').length, limit: vm.maxLength,
                isFlux: vm.isFluxSmsReply, isSending: vm.isSendingCurrentDraft,
                disabled: vm.isReplyButtonDisabled, validationStatus: validation?.status,
                contentMatches: validation?.content === vm.message,
                contextMatches: validation?.variablesKey === JSON.stringify(vm.messageVariables),
                currentConversation: vm.conversationId, validationConversation: validation?.conversationId,
                currentAccount: vm.accountId, validationAccount: validation?.accountId,
                currentInbox: vm.inboxId, validationInbox: validation?.inboxId,
              };
            }
            stack.push(node.component.subTree);
          }
          if (Array.isArray(node.children)) stack.push(...node.children);
          if (node.suspense?.activeBranch) stack.push(node.suspense.activeBranch);
        }
        return { replyComponentFound: false };
      }).catch(() => ({ debugUnavailable: true }));
      fs.writeFileSync(path.join(out, 'browser-state-debug.json'), JSON.stringify(debug, null, 2));
    }
    throw error;
  } finally {
    fs.writeFileSync(path.join(out, 'browser-results.json'), JSON.stringify({ results, errors, runtime: await browser.version(), isolated: true, realSmsSent: 0 }, null, 2));
    fs.writeFileSync(path.join(out, 'browser-editor-actions.json'), JSON.stringify(editorActions, null, 2));
    fs.writeFileSync(path.join(out, 'browser-previews.json'), JSON.stringify({ syntheticOnly: true, previews }, null, 2));
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
