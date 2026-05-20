// sidepanel/checkout-link-panel.js — 提链接面板（单节点获取订阅链接）
(function initCheckoutLinkPanel() {
  const btnToggle = document.getElementById('btn-toggle-checkout-link-section');
  const foldPanel = document.getElementById('checkout-link-fold');
  const sessionEmail = document.getElementById('checkout-link-session-email');
  const btnFetchSession = document.getElementById('btn-checkout-link-fetch-session');
  const selectPlan = document.getElementById('select-checkout-link-plan');
  const selectUiMode = document.getElementById('select-checkout-link-ui-mode');
  const selectRegion = document.getElementById('select-checkout-link-region');
  const tokenInput = document.getElementById('input-checkout-link-token');
  const btnGenerate = document.getElementById('btn-checkout-link-generate');
  const outputLink = document.getElementById('output-checkout-link');
  const btnCopy = document.getElementById('btn-checkout-link-copy');
  const btnOpen = document.getElementById('btn-checkout-link-open');
  const btnClear = document.getElementById('btn-checkout-link-clear');
  const statusContainer = document.getElementById('checkout-link-status');
  const statusText = document.getElementById('checkout-link-status-text');
  const summaryLabel = document.getElementById('checkout-link-summary');

  let generatedLink = '';
  let sessionAccessToken = '';

  // 折叠切换
  if (btnToggle && foldPanel) {
    btnToggle.addEventListener('click', () => {
      const isOpen = foldPanel.style.display !== 'none';
      foldPanel.style.display = isOpen ? 'none' : '';
      btnToggle.textContent = isOpen ? '展开' : '收起';
      btnToggle.setAttribute('aria-expanded', String(!isOpen));
    });
  }

  function setStatus(message, type) {
    if (!statusText) return;
    statusText.textContent = message;
    if (statusContainer) {
      statusContainer.className = 'ip-proxy-runtime-status ' + (
        type === 'ok' ? 'state-ok' :
        type === 'error' ? 'state-error' :
        type === 'pending' ? 'state-pending' : 'state-idle'
      );
    }
  }

  function setGeneratedLink(link) {
    generatedLink = link || '';
    if (outputLink) outputLink.value = generatedLink;
    if (btnCopy) btnCopy.disabled = !generatedLink;
    if (btnOpen) btnOpen.disabled = !generatedLink;
  }

  function setSessionDisplay(email, planType) {
    if (sessionEmail) {
      sessionEmail.textContent = email
        ? `${email}${planType ? ' (' + planType + ')' : ''}`
        : '未读取';
    }
  }

  // 读取 Session
  if (btnFetchSession) {
    btnFetchSession.addEventListener('click', async () => {
      btnFetchSession.disabled = true;
      setStatus('正在读取 ChatGPT session...', 'pending');
      try {
        const response = await chrome.runtime.sendMessage({
          type: 'CHECKOUT_LINK_FETCH_SESSION',
          source: 'sidepanel',
        });
        if (!response || typeof response.ok !== 'boolean') {
          setStatus('session 返回结果无效', 'error');
          return;
        }
        const session = response.session;
        setSessionDisplay(session?.email || '', session?.planType || '');
        if (session?.accessToken) {
          sessionAccessToken = session.accessToken;
          if (tokenInput) tokenInput.value = session.accessToken;
          setStatus(response.message || '已读取 session', 'ok');
        } else {
          setStatus(response.message || '未读取到 accessToken', 'error');
        }
      } catch (error) {
        setStatus(`读取失败：${error?.message || String(error)}`, 'error');
      } finally {
        btnFetchSession.disabled = false;
      }
    });
  }

  // 生成链接
  if (btnGenerate) {
    btnGenerate.addEventListener('click', async () => {
      setStatus('正在生成订阅链接...', 'pending');
      btnGenerate.disabled = true;
      const raw = (tokenInput && tokenInput.value.trim()) ? tokenInput.value.trim() : sessionAccessToken;
      if (!raw) {
        setStatus('没有 accessToken，请先读取 session 或手动粘贴。', 'error');
        btnGenerate.disabled = false;
        return;
      }

      const options = {
        planName: selectPlan ? selectPlan.value : 'chatgptplusplan',
        uiMode: selectUiMode ? selectUiMode.value : 'custom',
        region: selectRegion ? selectRegion.value : 'US',
      };

      try {
        const response = await chrome.runtime.sendMessage({
          type: 'CHECKOUT_LINK_CREATE',
          source: 'sidepanel',
          payload: { raw, options },
        });
        if (!response || typeof response.ok !== 'boolean') {
          setStatus('生成失败：返回结果无效', 'error');
          setGeneratedLink('');
          return;
        }
        const link = response.link || response.url || '';
        if (!response.ok || !link) {
          setStatus(response.message || '生成失败', 'error');
          setGeneratedLink('');
          return;
        }
        setGeneratedLink(link);
        setStatus(response.message || '链接生成成功', 'ok');
        if (summaryLabel) summaryLabel.textContent = link.length > 60 ? link.slice(0, 58) + '...' : link;
      } catch (error) {
        setStatus(`生成失败：${error?.message || String(error)}`, 'error');
        setGeneratedLink('');
      } finally {
        btnGenerate.disabled = false;
      }
    });
  }

  // 复制
  if (btnCopy) {
    btnCopy.addEventListener('click', async () => {
      if (!generatedLink) return;
      try {
        await navigator.clipboard.writeText(generatedLink);
        setStatus('已复制链接', 'ok');
      } catch {
        // fallback
        if (outputLink) {
          outputLink.select();
          document.execCommand('copy');
        }
        setStatus('已复制链接（兼容方式）', 'ok');
      }
    });
  }

  // 打开
  if (btnOpen) {
    btnOpen.addEventListener('click', () => {
      if (generatedLink) {
        chrome.tabs.create({ url: generatedLink });
      }
    });
  }

  // 清空
  if (btnClear) {
    btnClear.addEventListener('click', () => {
      if (tokenInput) tokenInput.value = '';
      sessionAccessToken = '';
      setGeneratedLink('');
      setSessionDisplay('', '');
      setStatus('已清空', 'ok');
      if (summaryLabel) summaryLabel.textContent = '单节点生成订阅链接';
    });
  }
})();
