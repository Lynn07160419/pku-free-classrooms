// Exercise the actual auth UI and API against a disposable local database.
const assert = require('node:assert/strict');
const {mkdirSync} = require('node:fs');
const {join} = require('node:path');
const {chromium} = require('playwright');
const {returningContext} = require('./returning-visitor.cjs');

const origin = new URL(process.env.PKU_PERSONAL_TEST_URL || 'http://127.0.0.1:8794').origin;
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname), 'Use the local fixture server');
const output = process.env.PKU_RECOVERY_QA_DIR;
const options = ['父亲名字', '母亲名字', '出生地', '家乡', '小学名称', '第一只宠物的名字', '自定义问题'];
const firstPassword = 'local-test-first-password';
const newPassword = 'local-test-reset-password';

async function logout(page) {
  if(!await page.locator('#account-button').isVisible())await page.locator('.mobile-menu summary').click();
  await page.locator('#account-button').click();
  await page.locator('#logout').click();
  await page.locator('#auth').waitFor({state: 'visible'});
}

async function showQuestion(page, username, question, prefilled) {
  await page.locator('#username').fill(prefilled ? username : '');
  await page.getByRole('button', {name: '找回密码', exact: true}).click();
  if (!prefilled) {
    await page.locator('#username').fill(username);
    await page.getByRole('button', {name: '查看密保问题', exact: true}).click();
  }
  await page.locator('#recovery-answer').waitFor();
  assert(await page.locator('#auth-password').isHidden());
  assert.equal(await page.locator('#recovery-question').innerText(), question);
  assert(await page.locator('#auth-confirm-password').isHidden());
}

async function capture(page, name) {
  if (output) await page.screenshot({path: join(output, name)});
}

async function composeAnswer(page, field, pinyin, answer) {
  assert.equal(await field.getAttribute('type'), 'text');
  await field.fill('');
  await field.focus();
  const mask = () => field.evaluate(input => getComputedStyle(input).getPropertyValue('-webkit-text-security'));
  assert.equal(await mask(), 'none');
  const inputMethod = await page.context().newCDPSession(page);
  try {
    await inputMethod.send('Input.imeSetComposition', {
      text: pinyin, selectionStart: pinyin.length, selectionEnd: pinyin.length,
    });
    assert.equal(await field.inputValue(), pinyin);
    await inputMethod.send('Input.insertText', {text: answer});
  } finally {
    await inputMethod.detach();
  }
  assert.equal(await field.inputValue(), answer);
  await field.blur();
  assert.equal(await mask(), 'disc');
}

async function checkFlow(browser, width) {
  const mobile = width < 761;
  const context = await returningContext(browser, {viewport: {width, height: 844}, isMobile: mobile, hasTouch: mobile});
  const username = 'recovery_' + width + '_' + Date.now().toString(36);
  const question = mobile ? '小时候最常借书的地方叫什么？' : '家乡';
  const courseTitle = '密保测试课程 ' + width;
  try {
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.clock.install({time: new Date('2026-11-05T09:00:00+08:00')});
    await page.goto(origin + '/my/');
    await page.locator('[data-auth="register"]').click();
    const fields = page.locator('#register-recovery-fields');
    await fields.getByRole('button', {name: /^密保问题/}).click();
    assert.deepEqual(await page.getByRole('option').allTextContents(), options);
    if (!mobile) await capture(page, 'desktop-options.png');
    await page.getByRole('option', {name: mobile ? '自定义问题' : question, exact: true}).click();
    const custom = fields.locator('[name="custom_question"]');
    if (mobile) {
      await custom.fill(question);
      if (width === 390) await capture(page, 'mobile-registration.png');
    } else {
      assert(await custom.isHidden());
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator('#username').fill(username);
    await page.locator('#auth-password').fill(firstPassword);
    await composeAnswer(page, fields.locator('[name="answer"]'), 'qinghe', '青禾');
    await page.getByRole('button', {name: '创建账号', exact: true}).click();
    await page.locator('#timetable').waitFor();

    const session = await (await page.request.get(origin + '/api/auth/session')).json();
    const saved = await page.request.post(origin + '/api/me/courses', {
      headers: {'Origin': origin, 'X-CSRF-Token': session.csrf},
      data: {
        title: courseTitle, building: '一教', room: '203', start_date: '2026-11-05',
        start_time: '10:10', end_time: '12:00', recurrence: {freq: 'none'},
      },
    });
    assert(saved.ok());

    await logout(page);
    await showQuestion(page, username, question, mobile);
    if (width === 390) await capture(page, 'mobile-answer.png');
    await composeAnswer(page, page.locator('#recovery-answer'), 'cuowu', '错误');
    await page.getByRole('button', {name: '验证答案', exact: true}).click();
    await page.getByText('用户名或密保答案不正确', {exact: true}).waitFor();
    assert(await page.locator('#auth-password').isHidden());
    await composeAnswer(page, page.locator('#recovery-answer'), 'qinghe', ' 青禾 ');
    await page.getByRole('button', {name: '验证答案', exact: true}).click();
    const confirm = page.locator('#auth-confirm-password');
    await confirm.waitFor();
    assert.equal(await page.locator('#recovery-answer').inputValue(), '');
    if (width === 390) await capture(page, 'mobile-reset.png');

    await page.locator('#auth-password').fill(newPassword);
    await confirm.fill(firstPassword);
    await page.getByRole('button', {name: '重设密码', exact: true}).click();
    await page.getByText('两次输入的新密码不一致', {exact: true}).waitFor();
    await confirm.fill(newPassword);
    await page.getByRole('button', {name: '重设密码', exact: true}).click();
    await page.getByText('密码已重设，请用新密码登录。', {exact: true}).waitFor();
    assert.equal(await page.locator('#username').inputValue(), username);
    await page.locator('#auth-password').fill(newPassword);
    await page.locator('#auth-submit').click();
    await page.getByText(courseTitle, {exact: true}).waitFor();

    if (!mobile) {
      if(!await page.locator('#account-button').isVisible())await page.locator('.mobile-menu summary').click();
  await page.locator('#account-button').click();
      await page.getByText('修改密保', {exact: true}).click();
      const settings = page.locator('#security-form');
      await settings.getByRole('button', {name: /^密保问题/}).click();
      await page.getByRole('option', {name: '出生地', exact: true}).click();
      await settings.locator('[name="password"]').fill(newPassword);
      await composeAnswer(page, settings.locator('[name="answer"]'), 'qiaobei', '桥北');
      await settings.getByRole('button', {name: '保存密保', exact: true}).click();
      await page.getByText('密保已保存。', {exact: true}).waitFor();
      await page.locator('#account-dialog .close-dialog').click();
      await logout(page);
      await showQuestion(page, username, '出生地');
      await composeAnswer(page, page.locator('#recovery-answer'), 'qiaobei', '桥北');
      await page.getByRole('button', {name: '验证答案', exact: true}).click();
      await page.locator('#auth-confirm-password').waitFor();
    }
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
}

(async () => {
  if (output) mkdirSync(output, {recursive: true});
  const browser = await chromium.launch({channel: 'chrome', headless: true});
  try {
    for (const width of [1440, 390, 320]) await checkFlow(browser, width);
    console.log('Security recovery passed at 1440, 390 and 320px with Chinese IME composition, including registration, password reset, course retention and account settings.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
