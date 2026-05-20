// background/checkout-link-extractor.js — 单节点提链接（参考 openai-plus-vxt v0.0.5）
// 通过当前 ChatGPT 登录态读取 accessToken，然后调用 ChatGPT checkout API 生成订阅链接，
// 让用户可以"在一个节点下生成链接，再到另一个节点下打开支付"，从而摆脱必须配置分流代理的限制。
(function attachCheckoutLinkExtractor(root) {
  const SESSION_URL = 'https://chatgpt.com/api/auth/session';
  const CHECKOUT_URL = 'https://chatgpt.com/backend-api/payments/checkout';
  const ACCESS_TOKEN_RE = /"accessToken"\s*:\s*"([^"]+)"/;
  const ACCESS_TOKEN_LOOSE_RE = /"accessToken"\s*:\s*"?([A-Za-z0-9_.-]+)/;
  const JWT_RE = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/;
  const CHECKOUT_SESSION_RE = /(cs_(?:live|test)_[A-Za-z0-9]+)/;
  const PROCESSOR_ENTITY_RE = /(?:\/checkout\/|processor_entity=)([A-Za-z0-9_]+)/;

  const REGION_BILLING = {
    US: { country: 'US', currency: 'USD' },
    ID: { country: 'ID', currency: 'IDR' },
    DE: { country: 'DE', currency: 'EUR' },
    JP: { country: 'JP', currency: 'JPY' },
  };

  const DEFAULT_CHECKOUT_OPTIONS = {
    planName: 'chatgptplusplan',
    uiMode: 'custom',
    region: 'US',
    workspaceName: 'MyTeam',
    seatQuantity: 5,
  };

  function isRecord(value) {
    return Boolean(value && typeof value === 'object');
  }

  function stringValue(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function shorten(text, limit = 600) {
    return String(text || '').replace(/\s+/g, ' ').slice(0, limit);
  }

  function parseJson(text) {
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  }

  function normalizePlanName(value) {
    return value === 'chatgptplusplan' || value === 'chatgptteamplan'
      ? value
      : DEFAULT_CHECKOUT_OPTIONS.planName;
  }

  function normalizeUiMode(value) {
    return value === 'hosted' ? 'hosted' : 'custom';
  }

  function normalizeRegion(value) {
    const region = String(value || DEFAULT_CHECKOUT_OPTIONS.region).trim().toUpperCase();
    return region === 'ID' || region === 'DE' || region === 'JP' || region === 'US'
      ? region
      : DEFAULT_CHECKOUT_OPTIONS.region;
  }

  function normalizeSeatQuantity(value) {
    const quantity = Number(value || DEFAULT_CHECKOUT_OPTIONS.seatQuantity);
    if (!Number.isInteger(quantity) || quantity < 1) {
      return DEFAULT_CHECKOUT_OPTIONS.seatQuantity;
    }
    return quantity;
  }

  function normalizeCheckoutOptions(value) {
    const source = isRecord(value) ? value : {};
    return {
      planName: normalizePlanName(source.planName),
      uiMode: normalizeUiMode(source.uiMode),
      region: normalizeRegion(source.region || source.country),
      workspaceName: String(source.workspaceName || source.workspace_name || DEFAULT_CHECKOUT_OPTIONS.workspaceName).trim()
        || DEFAULT_CHECKOUT_OPTIONS.workspaceName,
      seatQuantity: normalizeSeatQuantity(source.seatQuantity),
    };
  }

  function billingDetailsForRegion(region) {
    return REGION_BILLING[region] || REGION_BILLING.US;
  }

  function findAccessToken(value, depth = 0) {
    if (!isRecord(value) || depth > 4) {
      return '';
    }
    if (typeof value.accessToken === 'string') {
      return value.accessToken.trim();
    }
    for (const item of Object.values(value)) {
      const found = findAccessToken(item, depth + 1);
      if (found) {
        return found;
      }
    }
    return '';
  }

  function extractFromJson(text) {
    try {
      return findAccessToken(JSON.parse(text));
    } catch {
      return '';
    }
  }

  function extractFromAccessTokenField(text) {
    const quoted = ACCESS_TOKEN_RE.exec(text);
    if (quoted && quoted[1]) {
      return quoted[1].trim();
    }
    const loose = ACCESS_TOKEN_LOOSE_RE.exec(text);
    if (!loose || !loose[1]) {
      return '';
    }
    const stripped = loose[1].trim().replace(/[",}\]\s]+$/, '');
    const jwt = JWT_RE.exec(stripped);
    return (jwt && jwt[0] && jwt[0].trim()) || stripped;
  }

  function extractFirstJwt(text) {
    const match = JWT_RE.exec(text);
    return (match && match[0] && match[0].trim()) || '';
  }

  function extractAccessToken(raw) {
    const text = String(raw || '').trim();
    if (!text) {
      throw new Error('请输入包含 accessToken 的 JSON 或字符串');
    }
    const token = extractFromJson(text) || extractFromAccessTokenField(text) || extractFirstJwt(text);
    if (!token) {
      throw new Error('未找到 accessToken');
    }
    if (token.split('.').length !== 3) {
      throw new Error('accessToken 格式不正确');
    }
    return token;
  }

  function extractSessionInfo(data) {
    const user = isRecord(data.user) ? data.user : {};
    const account = isRecord(data.account) ? data.account : {};
    return {
      email: stringValue(user.email),
      planType: stringValue(account.planType) || stringValue(account.plan_type),
      accessToken: stringValue(data.accessToken),
      fetchedAt: Date.now(),
    };
  }

  async function fetchChatGptSession() {
    let response;
    try {
      response = await fetch(SESSION_URL, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'include',
        cache: 'no-store',
      });
    } catch (error) {
      return { ok: false, message: `无法请求 ChatGPT session：${String(error)}` };
    }

    const text = await response.text();
    const data = parseJson(text);
    if (!response.ok) {
      return {
        ok: false,
        message: `ChatGPT session HTTP ${response.status}：${shorten(text || response.statusText, 400)}`,
      };
    }
    if (!isRecord(data)) {
      return { ok: false, message: 'ChatGPT session 响应不是 JSON 对象' };
    }

    const session = extractSessionInfo(data);
    if (!session.accessToken) {
      return {
        ok: false,
        message: session.email ? '已读取账号信息，但 session 内没有 accessToken' : '未读取到登录 session（请先在浏览器登录 chatgpt.com）',
        session,
      };
    }
    return {
      ok: true,
      message: '已读取 ChatGPT session',
      session,
    };
  }

  // 在指定 tab 上下文中执行同样的 session 拉取（带页面 cookie）。
  // 如果 service worker 直接请求拿不到登录态，回退到这种方式。
  async function fetchChatGptSessionInTab() {
    const sessionUrl = 'https://chatgpt.com/api/auth/session';
    let response;
    try {
      response = await fetch(sessionUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'include',
        cache: 'no-store',
      });
    } catch (error) {
      return { ok: false, message: `无法请求 ChatGPT session：${String(error)}` };
    }

    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }

    if (!response.ok) {
      return {
        ok: false,
        message: `ChatGPT session HTTP ${response.status}：${String(text || response.statusText).slice(0, 400)}`,
      };
    }
    if (!data || typeof data !== 'object') {
      return { ok: false, message: 'ChatGPT session 响应不是 JSON 对象' };
    }
    const user = (data.user && typeof data.user === 'object') ? data.user : {};
    const account = (data.account && typeof data.account === 'object') ? data.account : {};
    const session = {
      email: typeof user.email === 'string' ? user.email.trim() : '',
      planType: typeof account.planType === 'string'
        ? account.planType.trim()
        : (typeof account.plan_type === 'string' ? account.plan_type.trim() : ''),
      accessToken: typeof data.accessToken === 'string' ? data.accessToken.trim() : '',
      fetchedAt: Date.now(),
    };
    if (!session.accessToken) {
      return {
        ok: false,
        message: session.email ? '已读取账号信息，但 session 内没有 accessToken' : '未读取到登录 session',
        session,
      };
    }
    return {
      ok: true,
      message: '已从当前标签页读取 ChatGPT session',
      session,
    };
  }

  async function findChatGptTab() {
    if (!chrome?.tabs?.query) {
      return null;
    }
    try {
      const tabs = await chrome.tabs.query({ url: ['https://chatgpt.com/*'] });
      if (Array.isArray(tabs) && tabs.length) {
        // 优先返回当前正在前台的 tab
        const active = tabs.find((tab) => tab && tab.active);
        return active || tabs[0];
      }
    } catch {
      // ignore
    }
    return null;
  }

  async function fetchChatGptSessionFromTab(tabId) {
    if (typeof tabId !== 'number' || !chrome?.scripting?.executeScript) {
      return null;
    }
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        func: fetchChatGptSessionInTab,
      });
      const result = Array.isArray(results) && results[0] ? results[0].result : null;
      if (result && typeof result === 'object' && typeof result.ok === 'boolean') {
        return result;
      }
    } catch (error) {
      return {
        ok: false,
        message: `无法在当前标签页读取 ChatGPT session：${String(error?.message || error)}`,
      };
    }
    return null;
  }

  async function resolveChatGptSession(options = {}) {
    const senderTabId = options && typeof options.senderTabId === 'number' ? options.senderTabId : null;

    // 先尝试用 service worker 自身的 cookies（manifest 里 host_permissions 包含 <all_urls>）
    const direct = await fetchChatGptSession();
    if (direct.ok) {
      return direct;
    }

    // 直接请求未拿到登录态，尝试在已经登录的 chatgpt 标签页里执行
    const candidateTab = await findChatGptTab();
    const candidateTabId = candidateTab && typeof candidateTab.id === 'number' ? candidateTab.id : senderTabId;
    if (typeof candidateTabId === 'number') {
      const inTab = await fetchChatGptSessionFromTab(candidateTabId);
      if (inTab && inTab.ok) {
        return inTab;
      }
      if (inTab && !inTab.ok && inTab.message) {
        // 如果标签页内的探测带回了具体错误，附带返回，便于用户排查
        return {
          ok: false,
          message: `${direct.message}；同时尝试当前 ChatGPT 标签页：${inTab.message}`,
          session: inTab.session || direct.session,
        };
      }
    }

    return {
      ok: false,
      message: `${direct.message}（请确认浏览器已登录 chatgpt.com 且当前节点能直连）`,
      session: direct.session,
    };
  }

  function buildCheckoutPayload(options) {
    const isPlus = options.planName === 'chatgptplusplan';
    const billingDetails = billingDetailsForRegion(options.region);
    const payload = {
      entry_point: isPlus ? 'all_plans_pricing_modal' : 'team_workspace_purchase_modal',
      plan_name: options.planName,
      billing_details: billingDetails,
      cancel_url: 'https://chatgpt.com/#pricing',
      checkout_ui_mode: options.uiMode,
      promo_campaign: {
        promo_campaign_id: isPlus ? 'plus-1-month-free' : 'team-1-month-free',
        is_coupon_from_query_param: false,
      },
    };
    if (!isPlus) {
      payload.team_plan_data = {
        workspace_name: options.workspaceName,
        price_interval: 'month',
        seat_quantity: options.seatQuantity,
      };
    }
    return payload;
  }

  function findProviderUrl(data) {
    const keys = ['url', 'stripe_hosted_url', 'checkout_url'];
    for (const key of keys) {
      const value = data[key];
      if (typeof value === 'string' && value.trim()) {
        return value.trim();
      }
    }
    return '';
  }

  function extractCheckoutSession(value) {
    const raw = String(value || '');
    const match = CHECKOUT_SESSION_RE.exec(raw);
    if (match && match[1]) {
      return match[1];
    }
    try {
      const decoded = decodeURIComponent(raw);
      const decodedMatch = CHECKOUT_SESSION_RE.exec(decoded);
      return (decodedMatch && decodedMatch[1]) || '';
    } catch {
      return '';
    }
  }

  function findCheckoutSession(data, providerUrl) {
    const direct = stringValue(data.checkout_session_id) || stringValue(data.session_id);
    if (direct) {
      return direct;
    }
    return extractCheckoutSession([
      providerUrl,
      stringValue(data.success_url),
      stringValue(data.cancel_url),
      stringValue(data.return_url),
      stringValue(data.client_secret),
    ].join(' '));
  }

  function findProcessorEntity(data, providerUrl, billingCountry) {
    const direct = stringValue(data.processor_entity);
    if (direct) {
      return direct;
    }
    const text = [
      providerUrl,
      stringValue(data.success_url),
      stringValue(data.cancel_url),
      stringValue(data.return_url),
    ].join(' ');
    const match = PROCESSOR_ENTITY_RE.exec(text);
    if (match && match[1]) {
      return match[1];
    }
    return billingCountry === 'US' ? 'openai_llc' : 'openai_ie';
  }

  function extractCheckoutResult(data, options) {
    const providerUrl = findProviderUrl(data);
    const billingDetails = billingDetailsForRegion(options.region);
    const sessionId = findCheckoutSession(data, providerUrl);
    const processorEntity = findProcessorEntity(data, providerUrl, billingDetails.country);
    const canonicalUrl = sessionId && processorEntity
      ? `https://chatgpt.com/checkout/${processorEntity}/${sessionId}`
      : '';
    return { providerUrl, canonicalUrl, billingDetails };
  }

  function selectOutputLink(result, uiMode) {
    if (uiMode === 'hosted') {
      return result.providerUrl || result.canonicalUrl;
    }
    return result.canonicalUrl || result.providerUrl;
  }

  function explainStripeCurrencyError(message) {
    if (!/cannot combine currencies on a single customer/i.test(message)) {
      return message;
    }
    return [
      'Stripe 限制：同一 customer 不能混用不同币种。',
      '这个账号当前已有 USD 订阅/会话，切到其他区会请求别的币种，因此被 Stripe 拒绝。',
      '请改用没有现有订阅的账号，或者切回原区域后再生成。',
    ].join(' ');
  }

  function extractResponseError(data, text) {
    let message = '';
    if (isRecord(data)) {
      if (typeof data.detail === 'string') {
        message = shorten(data.detail);
      }
      if (typeof data.error === 'string') {
        message = shorten(data.error);
      }
      if (isRecord(data.error)) {
        if (typeof data.error.detail === 'string') {
          message = shorten(data.error.detail);
        }
        if (typeof data.error.message === 'string') {
          message = shorten(data.error.message);
        }
      }
    }
    if (!message) {
      message = shorten(text || '请求失败');
    }
    return explainStripeCurrencyError(message);
  }

  async function createCheckoutLink(raw, optionsInput) {
    let token;
    let checkoutOptions;
    let payload;
    try {
      token = extractAccessToken(raw);
      checkoutOptions = normalizeCheckoutOptions(optionsInput);
      payload = buildCheckoutPayload(checkoutOptions);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }

    let response;
    try {
      response = await fetch(CHECKOUT_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        credentials: 'omit',
      });
    } catch (error) {
      return { ok: false, message: `ChatGPT checkout 请求失败：${String(error)}` };
    }

    const text = await response.text();
    const data = parseJson(text);
    if (!response.ok) {
      return {
        ok: false,
        message: `ChatGPT checkout HTTP ${response.status}：${extractResponseError(data, text)}`,
      };
    }
    if (!isRecord(data)) {
      return { ok: false, message: 'ChatGPT checkout 响应不是 JSON 对象' };
    }

    const result = extractCheckoutResult(data, checkoutOptions);
    const link = selectOutputLink(result, checkoutOptions.uiMode);
    if (!link) {
      const keys = Object.keys(data).slice(0, 12).join(', ') || '空';
      return { ok: false, message: `未找到订阅链接，响应字段：${keys}` };
    }

    return {
      ok: true,
      message: checkoutOptions.uiMode === 'hosted' ? '长链接生成成功' : '短链接生成成功',
      url: link,
      link,
      longUrl: result.providerUrl,
      shortUrl: result.canonicalUrl,
      providerUrl: result.providerUrl,
      canonicalUrl: result.canonicalUrl,
      uiMode: checkoutOptions.uiMode,
      planName: checkoutOptions.planName,
      billingDetails: {
        country: result.billingDetails.country,
        currency: result.billingDetails.currency,
      },
      responseKeys: Object.keys(data).slice(0, 20),
    };
  }

  root.MultiPageCheckoutLinkExtractor = {
    DEFAULT_CHECKOUT_OPTIONS,
    normalizeCheckoutOptions,
    extractAccessToken,
    fetchChatGptSession,
    resolveChatGptSession,
    createCheckoutLink,
  };
})(typeof self !== 'undefined' ? self : globalThis);
