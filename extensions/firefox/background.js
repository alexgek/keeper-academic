// Set this to your deployed Workers URL, e.g. 'https://keeper.<your-subdomain>.workers.dev'.
// If left empty, enter the server URL in the extension's options page instead.
const DEFAULT_SERVER = '';

// Get server URL from storage
async function getServerUrl() {
  const result = await browser.storage.local.get('serverUrl');
  return result.serverUrl || DEFAULT_SERVER;
}

// Get auth token from storage
async function getAuthToken() {
  const result = await browser.storage.local.get('authToken');
  return result.authToken || '';
}

// Handle toolbar button click
browser.browserAction.onClicked.addListener(async (tab) => {
  const serverUrl = await getServerUrl();
  const authToken = await getAuthToken();

  if (!serverUrl) {
    browser.notifications.create({
      type: 'basic',
      title: 'Keeper',
      message: 'Set your Keeper server URL in the extension options first',
      iconUrl: 'icon.png'
    });
    return;
  }

  try {
    const headers = { 'Content-Type': 'application/json' };
    if (authToken) headers['Authorization'] = `Bearer ${authToken}`;

    const response = await fetch(`${serverUrl}/api/articles`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        url: tab.url
      })
    });

    if (response.status === 409) {
      browser.notifications.create({
        type: 'basic',
        title: 'Keeper',
        message: 'Article already exists in your library'
      });
      return;
    }

    if (!response.ok) {
      throw new Error('Failed to save article');
    }

    browser.notifications.create({
      type: 'basic',
      title: 'Keeper',
      message: 'Article saved successfully!'
    });

    // Update badge
    browser.browserAction.setBadgeText({ text: '✓', tabId: tab.id });
    browser.browserAction.setBadgeBackgroundColor({ color: '#4CAF50', tabId: tab.id });

    setTimeout(() => {
      browser.browserAction.setBadgeText({ text: '', tabId: tab.id });
    }, 2000);

  } catch (error) {
    browser.notifications.create({
      type: 'basic',
      title: 'Keeper Error',
      message: `Failed to save article: ${error.message}`
    });
  }
});
