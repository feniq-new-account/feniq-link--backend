const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:5000/api';

function messageForLanguage(arabic, english) {
  let language = typeof document === 'undefined' ? null : document.documentElement.lang;
  try { language ||= localStorage.getItem('phoenix_lang'); } catch { /* Storage may be disabled. */ }
  return language === 'en' ? english : arabic;
}

// Why the access token lives in localStorage, and why that is not changing
// yet (audit F-05).
//
// localStorage is readable by any JavaScript running on this origin, so an
// XSS on this panel would yield a working admin token. The textbook answer
// is an HttpOnly cookie, which JavaScript cannot read at all. That is not a
// drop-in swap here, and the reasons are structural rather than effort:
//
//   - The token is a shared contract. The Flutter app sends the same JWT as
//     an `Authorization: Bearer` header from its own Dio interceptor, and
//     Socket.IO carries it in the handshake `auth` payload. A cookie only
//     helps the browser, so the server would have to accept both and the
//     two paths would drift.
//   - Cookies are sent automatically, which is exactly what makes them CSRF
//     -vulnerable. Today's Bearer header is immune by construction; moving
//     to cookies means introducing CSRF tokens across every mutating route.
//
// So the mitigation this round is to shrink the prize rather than move it:
// F-03 cut the access token from 7 days to 24 hours, and the refresh token
// that renews it is kept in sessionStorage (below) rather than here.
//
// Revisit HttpOnly cookies when the web panel no longer shares an auth
// contract with the mobile app, or when a CSRF layer exists for other
// reasons. Until then this is a known, accepted, and bounded risk.
const TOKEN_STORAGE_KEY = 'phoenix.admin.token';

// The refresh token deliberately does NOT sit beside the access token.
//
// It is valid for 30 days against the access token 24 hours, so putting it
// in localStorage would have made an XSS strictly more valuable than before
// F-03 - the opposite of the finding's intent. sessionStorage is scoped to
// the tab and cleared when it closes, which caps what a stolen refresh token
// is worth at one browsing session. The cost is that closing the browser
// means logging in again, which is the right trade for a panel that can
// approve accounts and move money.
const REFRESH_TOKEN_STORAGE_KEY = 'phoenix.admin.refresh';

export function getToken() {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
  notifyTokenChanged(token ?? null);
}

export function getRefreshToken() {
  return sessionStorage.getItem(REFRESH_TOKEN_STORAGE_KEY);
}

export function setRefreshToken(token) {
  if (token) {
    sessionStorage.setItem(REFRESH_TOKEN_STORAGE_KEY, token);
  } else {
    sessionStorage.removeItem(REFRESH_TOKEN_STORAGE_KEY);
  }
}

// Stores or clears both halves of a session at once, so a caller can never
// leave one behind.
// Accepts null to clear, so `= {}` is not enough - a default only fills in
// for undefined and destructuring null throws.
export function setSession(session) {
  const { token, refreshToken } = session ?? {};
  setRefreshToken(refreshToken ?? null);
  setToken(token ?? null);
}

// The socket bakes the JWT into its handshake at connect time and replays
// that same value on every automatic reconnect, so it cannot notice a silent
// refresh on its own - it would keep retrying forever with a dead credential
// and, since nothing renders the connection state, do it invisibly.
// RealtimeProvider subscribes here and reconnects with the new token.
const tokenListeners = new Set();

export function onTokenChange(listener) {
  tokenListeners.add(listener);
  return () => tokenListeners.delete(listener);
}

function notifyTokenChanged(token) {
  for (const listener of tokenListeners) {
    try {
      listener(token);
    } catch {
      // A misbehaving listener must not break authentication.
    }
  }
}

export class ApiError extends Error {
  // `code` and `details` are what the backend's errorHandler.js already sends
  // alongside every ApiError message - carried through so a caller can react
  // to a specific rejection (a rename that needs confirming, say) instead of
  // only being able to show the sentence.
  constructor(message, status, code = null, details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// Matches the Flutter app's own Dio timeout (api_client.dart) for a plain
// JSON call.
const DEFAULT_TIMEOUT_MS = 15 * 1000;
// File transfer endpoints (download/upload/import) need more room than a
// JSON round trip - Cloudinary and Excel parsing both take longer than 15s
// is comfortable for.
const TRANSFER_TIMEOUT_MS = 60 * 1000;

// Every fetch() in this file used to have no timeout at all, so a hung
// connection (dead network, a server that never answers) waited on nothing
// shorter than the browser's own default - which can be minutes. This wraps
// fetch with an AbortController on a fixed clock instead, and turns the
// resulting AbortError into the same ApiError shape every caller already
// knows how to handle (none of them expect a raw AbortError).
async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new ApiError(
        messageForLanguage('انتهت مهلة الاتصال. قد تكون العملية وصلت إلى الخادم؛ أعد المحاولة بنفس البيانات لتأكيد النتيجة.', 'The request timed out. It may have reached the server; retry with the same details to confirm the result.'),
        0,
        'REQUEST_TIMEOUT'
      );
    }
    throw new ApiError(messageForLanguage('تعذّر الاتصال بالخادم. تحقّق من اتصالك وأعد المحاولة.', 'Unable to reach the server. Check your connection and retry.'), 0, 'NETWORK_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
  }
}

// The single in-flight refresh. A dashboard page can fire half a dozen
// requests at once and, at expiry, get half a dozen 401s back together.
// Because the backend rotates the refresh token on every use, letting them
// all refresh would mean five of the six spending an already-consumed token
// and logging the operator out. They await this one promise instead.
let inFlightRefresh = null;

async function performRefresh() {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return false;

  try {
    const response = await fetchWithTimeout(
      `${API_BASE_URL}/auth/refresh`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      },
      DEFAULT_TIMEOUT_MS
    );
    if (response.status >= 500 || response.status === 429) {
      throw new ApiError(messageForLanguage('تعذّر تجديد الجلسة مؤقتاً. جلستك محفوظة؛ أعد المحاولة.', 'Session renewal is temporarily unavailable. Your session is saved; retry.'), response.status, 'SESSION_REFRESH_UNAVAILABLE');
    }
    if (!response.ok) return false;

    const data = await response.json().catch(() => null);
    if (!data?.token) throw new ApiError(messageForLanguage('تعذّر تأكيد تجديد الجلسة. أعد المحاولة.', 'Unable to confirm session renewal. Retry.'), 503, 'SESSION_REFRESH_UNAVAILABLE');

    setSession({ token: data.token, refreshToken: data.refreshToken });
    return true;
  } catch (error) {
    // Offline, DNS, CORS - "could not refresh", never "session is over".
    // Nothing is cleared here; that decision belongs to the caller.
    throw error;
  }
}

// Server-side sign-out (security review 2026-12-03): revoke the refresh
// token before forgetting it, so a copied token dies with the session.
// Best effort and never blocking - the local session is cleared regardless.
export function revokeRefreshToken() {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return Promise.resolve();
  return fetchWithTimeout(
    `${API_BASE_URL}/auth/logout`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    },
    DEFAULT_TIMEOUT_MS
  ).then(() => undefined, () => undefined);
}

function refreshSession() {
  if (!inFlightRefresh) {
    inFlightRefresh = performRefresh().finally(() => {
      inFlightRefresh = null;
    });
  }
  return inFlightRefresh;
}

function buildHeaders(extra = {}) {
  const headers = { ...extra };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function request(path, { method = 'GET', body, _retried = false } = {}) {
  const response = await fetchWithTimeout(
    `${API_BASE_URL}${path}`,
    {
      method,
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: body ? JSON.stringify(body) : undefined,
    },
    DEFAULT_TIMEOUT_MS
  );

  // Since F-03 an access token expires every 24h, so a 401 is routine rather
  // than session-ending: spend the refresh token and replay once. Only if
  // that fails does the 401 reach the caller as a real rejection.
  if (response.status === 401 && !_retried) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return request(path, { method, body, _retried: true });
    }
  }

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const messages = {
      INVALID_DELIVERY_SCHEDULE: ['راجع أسماء المناطق والأيام والأوقات ومهلة التجهيز. لا تكرر يوم التوزيع داخل المنطقة.', 'Check region names, days, times and preparation hours. Do not duplicate a weekday within a region.'],
      DELIVERY_CHANGED: ['تغيرت إعدادات التوزيع. أعد تحميلها قبل الحفظ.', 'Delivery settings changed. Reload before saving.'],
      INVALID_APP_RELEASE: ['تعذّر التحقق من ملف التحديث أو إعداداته. راجع النسخة المنشورة وأرقام البناء والتواريخ.', 'Could not verify the update artifact or settings. Check the published release, build numbers and deadlines.'],
      APP_RELEASE_CHANGED: ['تغيرت إعدادات التحديث. أعد تحميلها قبل الحفظ.', 'Update settings changed. Reload before saving.'],
      FEATURE_NOT_ENABLED: ['هذه الميزة غير متاحة للمستودع حالياً. تواصل مع إدارة فينيق.', 'This feature is not currently available for the warehouse. Contact Feniq support.'],
      FEATURE_UNAVAILABLE: ['هذه الميزة غير مفعلة للمستودع. تواصل مع إدارة فينيق لتفعيلها.', 'This feature is not active for this warehouse. Contact Feniq to activate it.'],
      FOLLOW_UP_CHANGED: ['تغيّرت مدة المتابعة. أعد تحميل الصفحة قبل الحفظ.', 'Follow-up settings changed. Reload before saving.'],
      INVALID_FOLLOW_UP_SETTINGS: ['اختر مدة من 1 إلى 180 يوماً.', 'Choose 1–180 days.'],
      LOYALTY_CHANGED: ['تغيّرت إعدادات الولاء. أعد تحميلها قبل الحفظ.', 'Loyalty settings changed. Reload before saving.'],
      PHARMACY_LOCATION_CHANGED: ['تغيّر الموقع. أعد تحميل القائمة قبل الحفظ.', 'The location changed. Reload the list before saving.'],
      VISIT_POLICY_CHANGED: ['تغيّرت سياسة الزيارة. أعد تحميل الإعدادات.', 'The visit policy changed. Reload the settings.'],
      INVALID_VISIT_POLICY: ['النطاق 25–500 m والدقة 10–100 m وعمر القراءة 15–300 s.', 'Radius must be 25–500 m, accuracy 10–100 m, and reading age 15–300 s.'],
      INVALID_PHARMACY_LOCATION: ['أدخل إحداثيات صحيحة وحالة اعتماد الموقع.', 'Enter valid coordinates and a location approval status.'],
      ACCOUNTANT_REQUIRED: ['تسجيل الدفعات متاح لحساب المحاسب. يمكنك متابعة كشف الحساب.', 'Recording payments requires an accountant account. You can read the statement.'],
      INVALID_SUBSCRIPTION: ['تحقق من بيانات الاشتراك وتاريخ الانتهاء والميزات المختارة.', 'Check the subscription details, expiry date and selected features.'],
      INVALID_FEATURE_CONTROL: ['تحقق من الميزات وسبب التعديل ومرجع القرار وفترة الحق.', 'Check features, change reason, decision reference and entitlement dates.'],
      FEATURE_CONTROL_CHANGED: ['تغيرت الإعدادات بواسطة مستخدم آخر. أعد تحميلها قبل الحفظ.', 'Settings changed by another operator. Reload before saving.'],
      FEATURE_ALREADY_INCLUDED: ['الميزة مشمولة بحق قائم خلال الفترة المختارة. لا تضفها مرة ثانية.', 'This feature is already included during the selected period. Do not add it twice.'],
      BUNDLE_EXISTS: ['رمز الباقة مستخدم. المحتويات الجديدة تحتاج رمز إصدار جديداً.', 'Bundle code already exists. Changed contents require a new version code.'],
      BUNDLE_NOT_FOUND: ['تعذر العثور على الباقة المعتمدة. أعد تحميل القائمة.', 'Approved bundle not found. Reload the list.'],
      GRANT_NOT_FOUND: ['تعذر العثور على الحق المحدد لهذا المستودع.', 'Entitlement not found for this warehouse.'],
      GRANT_REVOKED: ['هذا الحق ملغى مسبقاً. أعد تحميل القائمة.', 'This entitlement is already revoked. Reload the list.'],
      GRANT_HISTORY_LIMIT: ['وصل سجل الحقوق إلى حد يحتاج مراجعة الإدارة، دون حذف أي حقوق سابقة.', 'Entitlement history needs administrative review; previous rights were preserved.'],
      OWNER_REQUIRED: ['تعديل تفضيلات الميزات متاح لصاحب المستودع.', 'Feature preferences require the warehouse owner account.'],
      INVALID_MEMBER_ACCESS: ['اختر دور الحساب وأدخل سبب التعديل ثم أعد تحميل الصلاحيات إذا لزم.', 'Choose an account role and provide a reason; reload access if needed.'],
      MEMBER_ACCESS_CHANGED: ['تغيرت صلاحيات هذا الحساب. أعد تحميلها قبل الحفظ.', 'This account access changed. Reload before saving.'],
      LAST_WAREHOUSE_OWNER: ['أضف صاحب مستودع فعالاً آخر قبل تغيير صلاحية المالك الوحيد.', 'Add another active owner before changing the only owner role.'],
      ACTIVE_ADMIN_REQUIRED: ['إدارة المنصة تتطلب حساب أدمن فعالاً.', 'Platform management requires an active administrator account.'],
      INVALID_COMMISSION_PREVIEW: ['تحقق من مبالغ المعاينة والفواتير المختارة ومرجع العقد.', 'Check preview amounts, selected invoices and contract reference.'],
      RETURN_POLICY_REVIEW_REQUIRED: ['أثر المرتجع على العمولة يحتاج سياسة معتمدة قبل الحساب.', 'Return commission treatment needs an approved policy.'],
      INVALID_WAREHOUSE_MEMBER: ['تحقق من الاسم ونوع حساب المستودع.', 'Check the name and warehouse account type.'],
      WAREHOUSE_MEMBER_NOT_FOUND: ['الحساب غير مرتبط بهذا المستودع.', 'This account is not linked to this warehouse.'],
    };
    const localized = messages[data?.code];
    throw new ApiError(
      localized ? messageForLanguage(...localized) : data?.message ?? messageForLanguage('تعذّرت العملية. أعد المحاولة.', 'Something went wrong. Please try again.'),
      response.status,
      data?.code ?? null,
      data?.details ?? null
    );
  }

  return data;
}

// Bypass `request()` - it always sends/expects JSON, which doesn't fit a
// binary file download or a multipart upload.
//
// They each repeat its 401-refresh-retry step rather than inheriting it.
// Missing that was a real gap: after the 24h access token expired, the first
// template download or catalog import failed with "Download failed" instead
// of renewing silently, while every JSON screen recovered on its own. They
// all call the same single-flight refreshSession(), so a download and a page
// load expiring together still refresh once between them.
async function requestBlob(path, { _retried = false } = {}) {
  const headers = buildHeaders();
  const response = await fetchWithTimeout(`${API_BASE_URL}${path}`, { headers }, TRANSFER_TIMEOUT_MS);

  if (response.status === 401 && !_retried) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return requestBlob(path, { _retried: true });
    }
  }

  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new ApiError(data?.message ?? 'Download failed. Please try again.', response.status);
  }
  return response.blob();
}

// `fields`: extra text fields sent alongside the file (the import's column
// mapping, the admin's new-manufacturer confirmations). A refusal carries the
// backend's code/details, so the caller can react to one - the import's
// IMPORT_COLUMNS_UNRECOGNIZED opens the column-mapping step.
async function requestUpload(path, file, { _retried = false, fields } = {}) {
  const headers = buildHeaders();
  const formData = new FormData();
  formData.append('file', file);
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (value !== undefined && value !== null) formData.append(key, value);
  }
  const response = await fetchWithTimeout(
    `${API_BASE_URL}${path}`,
    { method: 'POST', headers, body: formData },
    TRANSFER_TIMEOUT_MS
  );

  if (response.status === 401 && !_retried) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return requestUpload(path, file, { _retried: true, fields });
    }
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(
      data?.message ?? 'Import failed. Please try again.',
      response.status,
      data?.code ?? null,
      data?.details ?? null
    );
  }
  return data;
}

// Like requestUpload, but for endpoints that take a file *alongside* other
// form fields (a banner's image + title/dates/productId) rather than just
// the file alone - caller builds the FormData itself. `method` defaults to
// POST (every create path) but a multipart edit (replacing an image on an
// existing banner/advertisement) needs PATCH.
async function requestFormData(path, formData, method = 'POST', { _retried = false } = {}) {
  const headers = buildHeaders();
  const response = await fetchWithTimeout(
    `${API_BASE_URL}${path}`,
    { method, headers, body: formData },
    TRANSFER_TIMEOUT_MS
  );

  if (response.status === 401 && !_retried) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return requestFormData(path, formData, method, { _retried: true });
    }
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(
      data?.message ?? 'Upload failed. Please try again.',
      response.status,
      data?.code ?? null,
      data?.details ?? null
    );
  }
  return data;
}

// Builds the multipart body for an advertisement create/update that includes
// an image. `items` is an array, so (unlike a banner's scalar fields) it has
// to travel as a JSON-encoded string field - the backend parses it back out
// (see warehouseAdvertisement.controller.js's normalizeAdvertisementBody).
function advertisementFormData(data, imageFile) {
  const formData = new FormData();
  formData.append('titleAr', data.titleAr);
  formData.append('titleEn', data.titleEn);
  formData.append('items', JSON.stringify(data.items));
  formData.append('totalPriceUsd', String(data.totalPriceUsd));
  // The rate the total was converted at, when it was (see
  // utils/exchangeRate.js). Absent for a total re-sent unchanged.
  if (data.rateUsed != null) formData.append('rateUsed', String(data.rateUsed));
  formData.append('startDate', data.startDate);
  formData.append('endDate', data.endDate);
  formData.append('image', imageFile);
  return formData;
}

export const api = {
  runtimeFeatures: () => request('/app/features'),
  // Non-financial rural-distribution operations. Admin is server-authorized.
  adminDistributionOverview: () => request('/admin/distribution/overview'),
  adminTripLiveLocation: (tripId) =>
    request('/admin/distribution/trips/' + encodeURIComponent(tripId) + '/location'),
  adminSaveTripRoute: (tripId, revision, routePoints, routeCorridorMeters) =>
    request('/admin/distribution/trips/' + encodeURIComponent(tripId) + '/route',
      { method: 'PUT', body: { revision, routePoints, routeCorridorMeters } }),
  adminDistributionDrivers: () => request('/admin/distribution/drivers'),
  adminCreateDistributionDriver: (body) =>
    request('/admin/distribution/drivers', { method: 'POST', body }),
  assignDistributionTripDriver: (tripId, revision, driverUserId) =>
    request('/admin/distribution/trips/' + encodeURIComponent(tripId) + '/assign-driver',
      { method: 'POST', body: { revision, driverUserId } }),
  adminDistributionTrips: ({ status, after } = {}) =>
    request('/admin/distribution/trips?' + new URLSearchParams({
      ...(status ? { status } : {}),
      ...(after ? { after } : {}),
    })),
  createDistributionTrip: (body) => request('/admin/distribution/trips', { method: 'POST', body }),
  startDistributionTrip: (id, revision) =>
    request('/admin/distribution/trips/' + encodeURIComponent(id) + '/start',
      { method: 'POST', body: { revision } }),
  updateDistributionStop: (id, stopId, body) =>
    request('/admin/distribution/trips/' + encodeURIComponent(id) + '/stops/' + encodeURIComponent(stopId),
      { method: 'PATCH', body }),
  completeDistributionTrip: (id, revision) =>
    request('/admin/distribution/trips/' + encodeURIComponent(id) + '/complete',
      { method: 'POST', body: { revision } }),
  cancelDistributionTrip: (id, revision, reason) =>
    request('/admin/distribution/trips/' + encodeURIComponent(id) + '/cancel',
      { method: 'POST', body: { revision, reason } }),

  platformAnalytics: ({ period = 'month', force = false } = {}) => request(`/admin/analytics?${new URLSearchParams({ period, ...(force ? { force: '1' } : {}) })}`),
  deliverySettings: () => request('/warehouse/delivery'),
  updateDeliverySettings: (body) => request('/warehouse/delivery', { method: 'PUT', body }),
  deliveryPharmacies: (q) => request(`/warehouse/delivery/pharmacies?q=${encodeURIComponent(q)}`),
  assignDeliveryPharmacy: (id, body) => request(`/warehouse/delivery/pharmacies/${id}`, { method: 'PUT', body }),
  rescheduleDelivery: (id, body) => request(`/warehouse/delivery/orders/${id}/reschedule`, { method: 'PUT', body }),
  warehouseInsights: ({ period = 'month', from, to, force } = {}) => request(`/warehouse/insights/report?${new URLSearchParams({ period, ...(from ? { from } : {}), ...(to ? { to } : {}), ...(force ? { force: '1' } : {}) })}`),
  warehouseFollowUp: ({ kind, after, force, limit } = {}) => request(`/warehouse/insights/follow-up?${new URLSearchParams({ kind, ...(limit ? { limit } : {}), ...(after ? { after } : {}), ...(force ? { force: '1' } : {}) })}`),
  warehouseFollowUpExport: (kind) => request(`/warehouse/insights/export?${new URLSearchParams({ kind })}`),
  warehouseInsightAlerts: () => request('/warehouse/insights/alerts'),
  saveWarehouseFollowUp: (body) => request('/warehouse/insights/settings', { method: 'PUT', body }),
  getVisitVerification: () => request('/admin/visit-verification'),
  saveVisitVerification: (body) => request('/admin/visit-verification', { method: 'PUT', body }),
  listAdminPharmacyLocations: ({ search, approval, after } = {}) => {
    const params = new URLSearchParams({ ...(search ? { search } : {}), ...(approval ? { approval } : {}), ...(after ? { after } : {}) });
    return request(`/admin/visit-verification/pharmacies?${params}`);
  },
  saveAdminPharmacyLocation: (id, body) => request(`/admin/visit-verification/pharmacies/${id}`, { method: 'PUT', body }),
  getAdminAppRelease: () => request('/admin/app-release'),
  inspectAdminAppRelease: (sourceOrigin) => request('/admin/app-release/inspect', { method: 'POST', body: { sourceOrigin } }),
  updateAdminAppRelease: (body) => request('/admin/app-release', { method: 'PUT', body }),

  listAdminWarehouseAccess: ({ search = '', after } = {}) => {
    const query = new URLSearchParams({ search, limit: '20' });
    if (after) query.set('after', after);
    return request(`/admin/warehouses?${query}`);
  },
  getAdminWarehouseMembers: (id) => request(`/admin/warehouses/${id}/members`),
  updateAdminWarehouseMemberRole: (id, userId, warehouseRole, access) => request(`/admin/warehouses/${id}/members/${userId}`, { method: 'PUT', body: { warehouseRole, ...access } }),
  createAdminWarehouseMember: (id, body) => request(`/admin/warehouses/${id}/members`, { method: 'POST', body }),
  getAdminWarehouseSubscription: (id) => request(`/admin/warehouses/${id}/subscription`),
  updateAdminWarehouseSubscription: (id, body) => request(`/admin/warehouses/${id}/subscription`, { method: 'PUT', body }),
  // Credit on/off for one warehouse - off is cash only at delivery.
  updateAdminWarehouseCredit: (id, allowsCredit) =>
    request(`/admin/warehouses/${id}/credit`, { method: 'PUT', body: { allowsCredit } }),
  getWarehouseSubscription: () => request('/warehouse/subscription'),
  getFeatureControl: () => request('/admin/feature-control'),
  saveFeatureControl: (body) => request('/admin/feature-control', { method: 'PUT', body }),
  getFeatureBundles: () => request('/admin/feature-control/bundles'),
  createFeatureBundle: (body) => request('/admin/feature-control/bundles', { method: 'POST', body }),
  getFeatureAudit: (warehouseId) => request(`/admin/feature-control/audit${warehouseId ? `?warehouseId=${encodeURIComponent(warehouseId)}` : ''}`),
  getWarehouseEntitlements: (id) => request(`/admin/warehouses/${id}/entitlements`),
  grantWarehouseFeatures: (id, body) => request(`/admin/warehouses/${id}/entitlements/grants`, { method: 'POST', body }),
  revokeWarehouseGrant: (id, grantId, body) => request(`/admin/warehouses/${id}/entitlements/grants/${grantId}/revoke`, { method: 'POST', body }),
  getMyEntitlements: () => request('/warehouse/entitlements'),
  saveMyFeatureConfiguration: (body) => request('/warehouse/entitlements/configuration', { method: 'PUT', body }),

  // Private documents are streamed with Authorization; never public media URLs.
  listAdminPharmacyLicences: ({ after } = {}) =>
    request('/admin/pharmacy-licenses' + (after ? '?after=' + encodeURIComponent(after) : '')),
  reviewAdminPharmacyLicence: (pharmacyId, decision, note = '') =>
    request('/admin/pharmacy-licenses/' + encodeURIComponent(pharmacyId) + '/review',
      { method: 'POST', body: { decision, note } }),
  downloadAdminPharmacyLicence: (pharmacyId) =>
    requestBlob('/admin/pharmacy-licenses/' + encodeURIComponent(pharmacyId) + '/document'),

  // TODO(re-enable-otp): unused by the current login flow - kept for a
  // future re-enable. The backend routes are still live.
  sendOtp: (phone) => request('/auth/otp/send', { method: 'POST', body: { phone } }),
  login: (phone, otpCode) => request('/auth/login', { method: 'POST', body: { phone, otpCode } }),
  // Section 6-2/3: the only login mechanism while OTP is disabled - used by
  // both admin and warehouse accounts (this panel serves both).
  loginWithPassword: (phone, password) =>
    request('/auth/login-password', { method: 'POST', body: { phone, password } }),
  me: () => request('/auth/me'),
  // No args: every pending account of both roles - used by the Dashboard's
  // stat card/recent list. (The Accounts management page uses adminAccounts
  // below instead.)
  pendingAccounts: ({ role, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (role) params.set('role', role);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/admin/pending-accounts${qs ? `?${qs}` : ''}`);
  },
  // The Accounts management page: both roles, every status, with type/status/
  // search filters and cursor "Load more" pagination. `role` is 'pharmacy' |
  // 'warehouse' (omit for all); `status` is 'active' | 'pending' | 'blocked'
  // (omit for all). Response carries { accounts, pagination:{hasMore,nextCursor},
  // counts:{all,active,pending,blocked} }.
  adminAccounts: ({ role, status, search, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (role) params.set('role', role);
    if (status) params.set('status', status);
    if (search) params.set('search', search);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/admin/accounts${qs ? `?${qs}` : ''}`);
  },
  createAdminWarehouse: (data) => request('/admin/warehouses', { method: 'POST', body: data }),
  approveAccount: (userId) => request(`/admin/accounts/${userId}/approve`, { method: 'POST' }),
  rejectAccount: (userId) => request(`/admin/accounts/${userId}/reject`, { method: 'POST' }),
  blockAccount: (userId) => request(`/admin/accounts/${userId}/block`, { method: 'POST' }),
  // Registration approval page: the syndicate list, the approval switch and the
  // admins' Telegram bot (backend adminRegistration.controller.js).
  getAdminMaintenancePreview: () => request('/admin/maintenance/preview'),
  previewTrialOrderReset: (before, includeOutForDelivery = false) =>
    request(`/admin/maintenance/trial-orders?before=${encodeURIComponent(before)}&includeOutForDelivery=${includeOutForDelivery ? 'true' : 'false'}`),
  executeTrialOrderReset: (body) => request('/admin/maintenance/trial-orders/cancel', { method: 'POST', body }),
  previewDemoWarehousePurge: (scope = 'demo') => request(`/admin/maintenance/demo-warehouses?scope=${encodeURIComponent(scope)}`),
  executeDemoWarehousePurge: (body) => request('/admin/maintenance/demo-warehouses/purge', { method: 'POST', body }),
  getPilotOrderAccess: () => request('/admin/pilot-access'),
  updatePilotOrderAccess: (body) => request('/admin/pilot-access', { method: 'PUT', body }),
  getLaunchSettings: () => request('/admin/launch'),
  updateLaunchSettings: (body) => request('/admin/launch', { method: 'PUT', body }),
  getPilotNotice: () => request('/admin/pilot-notice'),
  savePilotNotice: (body) => request('/admin/pilot-notice', { method: 'PUT', body }),
  registrationStatus: () => request('/admin/registration'),
  // The signed-in user's own password. The response carries a fresh session
  // (token + refreshToken): every other device is signed out.
  changePassword: (currentPassword, newPassword) =>
    request('/auth/change-password', { method: 'POST', body: { currentPassword, newPassword } }),
  uploadSyndicateList: (file) => requestUpload('/admin/registration/syndicate-list', file),
  checkRegistrationName: ({ name, pharmacyName, phone }) =>
    request('/admin/registration/check', { method: 'POST', body: { name, pharmacyName, phone } }),
  setApprovalRequired: (required) =>
    request('/admin/registration/approval', { method: 'PUT', body: { required } }),
  setAutoApproveMinScore: (minScore) =>
    request('/admin/registration/min-score', { method: 'PUT', body: { minScore } }),
  setTelegramBot: (token) =>
    request('/admin/registration/telegram/bot', { method: 'PUT', body: { token } }),
  removeTelegramBot: () => request('/admin/registration/telegram/bot', { method: 'DELETE' }),
  createTelegramLink: () => request('/admin/registration/telegram/link', { method: 'POST' }),
  unlinkTelegram: () => request('/admin/registration/telegram/link', { method: 'DELETE' }),
  unblockAccount: (userId) => request(`/admin/accounts/${userId}/unblock`, { method: 'POST' }),
  // Emergency password recovery - the manual stand-in for the pharmacy app's
  // /auth/forgot-password while no SMS provider is wired up. Admin-only, and
  // the server reaches pharmacies and warehouses only (never another admin).
  //
  // Lives under /auth, not /admin: the two audit rounds each built their own
  // endpoint for this, and the merge kept the /auth one because it shares
  // changePassword's hashing and session-revocation path. The field is
  // `newPassword` for the same reason - it is that endpoint's existing
  // contract.
  //
  // Returns no password: the panel keeps what it typed only for as long as the
  // modal is open, and nothing echoes it back afterwards.
  resetAccountPassword: (userId, { password, reason } = {}) =>
    request(`/auth/admin/reset-password/${userId}`, {
      method: 'POST',
      body: { newPassword: password, reason },
    }),
  sendAdminNotification: ({ titleAr, titleEn, bodyAr, bodyEn }) =>
    request('/admin/notifications', { method: 'POST', body: { titleAr, titleEn, bodyAr, bodyEn } }),
  warehouseOrders: ({ status, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/warehouse/orders${qs ? `?${qs}` : ''}`);
  },
  warehouseOrderDetail: (orderId) => request(`/warehouse/orders/${orderId}`),
  advanceOrderStatus: (orderId, transition) =>
    request(`/warehouse/orders/${orderId}/advance-status`, { method: 'POST', body: transition }),
  updateOrderItems: (orderId, { addItems, removeItems, updateItems, updatePackages, removePackages }) =>
    request(`/warehouse/orders/${orderId}/items`, {
      method: 'PATCH',
      body: { addItems, removeItems, updateItems, updatePackages, removePackages },
    }),
  // Per-order proof-of-delivery toggle - flips just order.requiresDeliverySealPhoto.
  setOrderDeliverySealRequirement: (orderId, requiresDeliverySealPhoto) =>
    request(`/warehouse/orders/${orderId}/delivery-seal`, {
      method: 'PATCH',
      body: { requiresDeliverySealPhoto },
    }),
  categories: () => request('/categories'),
  // No args: the full, alphabetical list - used by the banner/offer "linked
  // product" pickers, which need every product. Pass { limit, after } for
  // the Products management page's own paginated, newest-first view. Pass
  // { available: true } (the order-items editor's "add item" picker) to get
  // only products the pharmacy could actually receive right now. Pass
  // { manufacturer } (the catalog page, once a company card is opened) to get
  // that company's products only - an exact match, and applied server-side so
  // "Load more" pages within the company.
  warehouseProducts: ({ limit, after, available, manufacturer } = {}) => {
    const params = new URLSearchParams();
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    if (available) params.set('available', 'true');
    if (manufacturer) params.set('manufacturer', manufacturer);
    const qs = params.toString();
    return request(`/warehouse/products${qs ? `?${qs}` : ''}`);
  },
  createWarehouseProduct: (data) => request('/warehouse/products', { method: 'POST', body: data }),
  // The warehouse's override image for its own product (catalog overhaul
  // Phase 9) - uploaded, never a typed link. Clearing it is an update with
  // image: null.
  uploadWarehouseProductImage: (productId, file) => {
    const formData = new FormData();
    formData.append('image', file);
    return requestFormData(`/warehouse/products/${productId}/image`, formData);
  },
  updateWarehouseProduct: (productId, changes) =>
    request(`/warehouse/products/${productId}`, { method: 'PATCH', body: changes }),
  // Filtered (status pill / search / discount range) and cursor-paginated -
  // the Warehouse Offers page's own paginated, filtered view. `status` is
  // one of OFFER_FILTERS ('all' | 'review' | 'active' | 'upcoming' |
  // 'expired' | 'permanent'). Response carries reviewCount independent of
  // whichever status is passed - the Review pill's badge.
  warehouseOffers: ({ status, search, minDiscount, maxDiscount, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (search) params.set('search', search);
    if (minDiscount !== undefined && minDiscount !== '') params.set('minDiscount', minDiscount);
    if (maxDiscount !== undefined && maxDiscount !== '') params.set('maxDiscount', maxDiscount);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/warehouse/offers${qs ? `?${qs}` : ''}`);
  },
  createWarehouseOffer: (data) => request('/warehouse/offers', { method: 'POST', body: data }),
  // An edit to a still-pending offer is applied in place; an edit to an
  // approved offer is parked for admin review (backend updateOffer).
  updateWarehouseOffer: (offerId, data) =>
    request(`/warehouse/offers/${offerId}`, { method: 'PATCH', body: data }),
  deleteWarehouseOffer: (offerId) => request(`/warehouse/offers/${offerId}`, { method: 'DELETE' }),
  // No args: the moderation queue (pending offers + parked edits) - used by the
  // Dashboard's stat card/recent list.
  pendingOffers: () => request('/admin/offers'),
  // Section 5: every offer, every warehouse, every status - filtered (status
  // pill / search / discount range) and cursor-paginated, the Admin Offers
  // page's own paginated view. Response carries reviewCount independent of
  // whichever status is passed - the Review pill's badge.
  allOffers: ({ status, search, minDiscount, maxDiscount, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (search) params.set('search', search);
    if (minDiscount !== undefined && minDiscount !== '') params.set('minDiscount', minDiscount);
    if (maxDiscount !== undefined && maxDiscount !== '') params.set('maxDiscount', maxDiscount);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/admin/offers/all${qs ? `?${qs}` : ''}`);
  },
  // `version`: the offer version on screen - the server refuses with
  // OFFER_CHANGED if the warehouse changed the offer since it was loaded.
  approveOffer: (offerId, version) =>
    request(`/admin/offers/${offerId}/approve`, { method: 'POST', body: { version } }),
  rejectOffer: (offerId, version) =>
    request(`/admin/offers/${offerId}/reject`, { method: 'POST', body: { version } }),
  updateAdminOffer: (offerId, data) => request(`/admin/offers/${offerId}`, { method: 'PATCH', body: data }),
  deleteAdminOffer: (offerId) => request(`/admin/offers/${offerId}`, { method: 'DELETE' }),

  // Discount codes. The code string itself is generated by the server; the
  // form sends only the terms ({ type, value, startDate, endDate, maxUses,
  // maxUsesPerPharmacy }) plus, on create, an optional pharmacyId (none =
  // a general code). `status` is one of the discountCodesFilters.js pills.
  // Every list response carries reviewCount - the Review pill's badge.
  warehouseDiscountCodes: ({ status, search, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (status && status !== 'all') params.set('status', status);
    if (search) params.set('search', search);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/warehouse/discount-codes${qs ? `?${qs}` : ''}`);
  },
  createWarehouseDiscountCode: (data) => request('/warehouse/discount-codes', { method: 'POST', body: data }),
  // A pending code is edited in place; an approved code's edit waits for the
  // admin, and the code keeps working on its current terms meanwhile.
  updateWarehouseDiscountCode: (id, data) =>
    request(`/warehouse/discount-codes/${id}`, { method: 'PATCH', body: data }),
  // No approval needed - the warehouse pays for its own codes.
  stopWarehouseDiscountCode: (id) => request(`/warehouse/discount-codes/${id}/stop`, { method: 'POST' }),
  // `view`: 'review' (warehouse codes waiting for a decision), 'admin' (the
  // admins' own codes) or 'all'.
  adminDiscountCodes: ({ view, status, search, warehouseId, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (view) params.set('view', view);
    if (status && status !== 'all') params.set('status', status);
    if (search) params.set('search', search);
    if (warehouseId) params.set('warehouseId', warehouseId);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/admin/discount-codes${qs ? `?${qs}` : ''}`);
  },
  createAdminDiscountCode: (data) => request('/admin/discount-codes', { method: 'POST', body: data }),
  // `version`: the code version on screen - refused with
  // DISCOUNT_CODE_VERSION_CONFLICT if it changed since it was loaded.
  updateAdminDiscountCode: (id, data, version) =>
    request(`/admin/discount-codes/${id}`, { method: 'PATCH', body: { ...data, version } }),
  approveDiscountCode: (id, version) =>
    request(`/admin/discount-codes/${id}/approve`, { method: 'POST', body: { version } }),
  rejectDiscountCode: (id, note, version) =>
    request(`/admin/discount-codes/${id}/reject`, { method: 'POST', body: { note, version } }),
  stopAdminDiscountCode: (id) => request(`/admin/discount-codes/${id}/stop`, { method: 'POST' }),
  // Always paginated, unlike `warehouseProducts` above: this backs the
  // advertisement product picker, which searches server-side a page at a time
  // rather than pulling the whole catalog down to filter it here.
  // `available`: only products a pharmacy could receive right now.
  searchWarehouseProducts: ({ q, limit, after, available } = {}) => {
    const params = new URLSearchParams();
    // `search` (was `q`) at the HTTP boundary - unified with every other
    // text-search endpoint. Kept as `q` in this function's own arguments so
    // every existing caller (e.g. the advertisement product picker) is
    // unchanged.
    if (q) params.set('search', q);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    if (available) params.set('available', 'true');
    const qs = params.toString();
    return request(`/warehouse/products/search${qs ? `?${qs}` : ''}`);
  },
  // Pass { status } to filter to one of the package's three statuses; omit
  // for every one of the warehouse's own packages, as before this filter
  // existed.
  warehouseAdvertisements: ({ status } = {}) =>
    request(`/warehouse/advertisements${status ? `?status=${status}` : ''}`),
  // `imageFile`, when given, attaches/replaces the package's optional image -
  // sent as multipart (items/totalPriceUsd travel JSON-encoded as form
  // fields, same reasoning as the banner uploads above). Without it, this
  // stays the plain JSON POST/PATCH it always was.
  createWarehouseAdvertisement: (data, imageFile) => {
    if (imageFile) {
      return requestFormData('/warehouse/advertisements', advertisementFormData(data, imageFile));
    }
    return request('/warehouse/advertisements', { method: 'POST', body: data });
  },
  updateWarehouseAdvertisement: (advertisementId, data, imageFile) => {
    if (imageFile) {
      return requestFormData(
        `/warehouse/advertisements/${advertisementId}`,
        advertisementFormData(data, imageFile),
        'PATCH'
      );
    }
    return request(`/warehouse/advertisements/${advertisementId}`, { method: 'PATCH', body: data });
  },
  deleteWarehouseAdvertisement: (advertisementId) =>
    request(`/warehouse/advertisements/${advertisementId}`, { method: 'DELETE' }),
  // Either direction, restricted server-side to an approved package
  // (ADVERTISEMENT_NOT_APPROVED otherwise) - a warehouse can pause AND
  // re-enable its own package, same as an admin can for any package.
  setWarehouseAdvertisementAvailability: (advertisementId, isAvailable) =>
    request(`/warehouse/advertisements/${advertisementId}/availability`, {
      method: 'PATCH',
      body: { isAvailable },
    }),
  // Same two shapes as pendingOffers: no args for the full pending list,
  // { limit, after } for the management page's paginated view. `status`
  // ('pending' | 'approved' | 'rejected') picks which list that paginated
  // view shows - the Advertisements page's three tabs all use this.
  pendingAdvertisements: ({ status, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/admin/advertisements${qs ? `?${qs}` : ''}`);
  },
  // Every advertisement, every warehouse, every status, unpaginated. Not used
  // by the Advertisements page (its Rejected tab now uses pendingAdvertisements
  // above like the other two) - kept for any other caller that wants the full
  // unfiltered set.
  allAdvertisements: () => request('/admin/advertisements/all'),
  approveAdvertisement: (advertisementId) =>
    request(`/admin/advertisements/${advertisementId}/approve`, { method: 'POST' }),
  rejectAdvertisement: (advertisementId, rejectionNote) =>
    request(`/admin/advertisements/${advertisementId}/reject`, {
      method: 'POST',
      body: { rejectionNote },
    }),
  // Direct content edit, at any status - the admin IS the approval authority,
  // so (unlike a warehouse edit) this never sends the package back for review.
  // `imageFile`, when given, attaches/replaces the package's image too.
  updateAdminAdvertisement: (advertisementId, data, imageFile) => {
    if (imageFile) {
      return requestFormData(
        `/admin/advertisements/${advertisementId}`,
        advertisementFormData(data, imageFile),
        'PATCH'
      );
    }
    return request(`/admin/advertisements/${advertisementId}`, { method: 'PATCH', body: data });
  },
  deleteAdminAdvertisement: (advertisementId) =>
    request(`/admin/advertisements/${advertisementId}`, { method: 'DELETE' }),
  // Either direction. An admin can flip any package's availability regardless
  // of which warehouse owns it.
  setAdvertisementAvailability: (advertisementId, isAvailable) =>
    request(`/admin/advertisements/${advertisementId}/availability`, {
      method: 'PATCH',
      body: { isAvailable },
    }),
  // No args: the full list - used by WarehouseOrderDetailPage's "does this
  // order already have a pending return" lookup. Pass { status, limit, after }
  // for the Returns management page's own paginated, newest-first, filterable view.
  warehouseReturns: ({ status, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (status && status !== 'all') params.set('status', status);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/warehouse/returns${qs ? `?${qs}` : ''}`);
  },
  warehouseReturnDetail: (returnId) => request(`/warehouse/returns/${returnId}`),
  // Money-Flow V2: what approving would credit, before committing to it.
  // Read-only - creates nothing.
  returnCreditPreview: (returnId) => request(`/warehouse/returns/${returnId}/credit-preview`),
  approveReturn: (returnId) => request(`/warehouse/returns/${returnId}/approve`, { method: 'POST' }),
  rejectReturn: (returnId, rejectionNote) =>
    request(`/warehouse/returns/${returnId}/reject`, { method: 'POST', body: { rejectionNote } }),
  // Field reps (WarehouseRepsPage / WarehouseRepDetailPage).
  warehouseReps: () => request('/warehouse/reps'),
  createWarehouseRep: ({ name, phone, password, commissionRate, warehouseShareToRep }) =>
    request('/warehouse/reps', {
      method: 'POST',
      body: { name, phone, password, commissionRate, warehouseShareToRep },
    }),
  updateWarehouseRep: (repId, changes) => request(`/warehouse/reps/${repId}`, { method: 'PATCH', body: changes }),
  resetWarehouseRepPassword: (repId, password) =>
    request(`/warehouse/reps/${repId}/reset-password`, { method: 'POST', body: { password } }),
  warehouseRepPharmacies: (repId) => request(`/warehouse/reps/${repId}/pharmacies`),
  searchPharmaciesForReps: (q) => request(`/warehouse/reps/pharmacy-search?q=${encodeURIComponent(q)}`),
  assignPharmacyRep: (pharmacyId, repId) =>
    request(`/warehouse/reps/pharmacies/${pharmacyId}/rep`, { method: 'PUT', body: { repId } }),
  pharmacyVisitCode: (pharmacyId) => request(`/warehouse/reps/pharmacies/${pharmacyId}/visit-code`),
  warehouseRepVisits: ({ repId, pharmacyId, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (repId) params.set('repId', repId);
    if (pharmacyId) params.set('pharmacyId', pharmacyId);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/warehouse/reps/visits${qs ? `?${qs}` : ''}`);
  },
  warehouseReviews: ({ limit, after, rating } = {}) => {
    const params = new URLSearchParams();
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    if (rating) params.set('rating', rating);
    const qs = params.toString();
    return request(`/warehouse/reviews${qs ? `?${qs}` : ''}`);
  },
  ratePharmacy: (orderId, rating, comment) =>
    request('/warehouse/reviews', { method: 'POST', body: { orderId, rating, comment } }),
  // Always one page (catalog overhaul Phase 10): { search, warehouseId,
  // categoryId, manufacturer, limit, after } - the Products management page
  // and the Banners composer's product picker.
  adminProducts: ({ search, warehouseId, categoryId, manufacturer, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (warehouseId) params.set('warehouseId', warehouseId);
    if (categoryId) params.set('categoryId', categoryId);
    if (manufacturer) params.set('manufacturer', manufacturer);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/admin/products${qs ? `?${qs}` : ''}`);
  },
  // Just the number, for the Dashboard's stat card - it used to call
  // adminProducts() with no limit and read `.length`, which downloaded every
  // product on the platform to render one integer.
  adminProductsCount: () => request('/admin/products/count'),
  adminProductWarehouses: () => request('/admin/products/warehouses'),
  updateAdminProduct: (productId, changes) =>
    request(`/admin/products/${productId}`, { method: 'PATCH', body: changes }),
  deleteAdminProduct: (productId) => request(`/admin/products/${productId}`, { method: 'DELETE' }),
  exchangeRate: () => request('/exchange-rate'),
  // Money-Flow V2 - the platform's side of commission. The warehouse's own
  // Settlement tab shows the same computation for itself; this is every
  // warehouse at once, plus what each has actually handed over.
  //
  // `from`/`to` are free - the admin picks any window - and are applied to the
  // whole table, so the figures on every row describe the same period.
  // Explicit draft only. These admin settings DO NOT touch live commission
  // posting, historical invoices or pharmacy balances.
  getQuarterAllocationDraft: () => request('/admin/commission/allocation-draft'),
  saveQuarterAllocationDraft: (body) =>
    request('/admin/commission/allocation-draft', { method: 'PUT', body }),
  previewQuarterAllocationDraft: (body) =>
    request('/admin/commission/allocation-draft/preview', { method: 'POST', body }),

  adminCommissionOverview: ({ from, to } = {}) => {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const qs = params.toString();
    return request(`/admin/commission/overview${qs ? `?${qs}` : ''}`);
  },
  adminCommissionWarehouse: (warehouseId, { from, to, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/admin/commission/warehouses/${warehouseId}${qs ? `?${qs}` : ''}`);
  },
  // `direction`: 'from_warehouse' (default - the warehouse paid its
  // commission) or 'to_warehouse' (a payout: the platform paid the warehouse
  // the discount-code compensation it owed it).
  recordCommissionCollection: (data) =>
    request('/admin/commission/collections', { method: 'POST', body: data }),
  // Like a payment, a collection is corrected by reversing it, never by
  // editing or deleting - the row stays visible with the reason that undid it.
  reverseCommissionCollection: (id, body) =>
    request(`/admin/commission/collections/${id}/reverse`, { method: 'POST', body }),

  adminExchangeRate: () => request('/admin/exchange-rate'),
  setExchangeRate: (usdToSyp) => request('/admin/exchange-rate', { method: 'PATCH', body: { usdToSyp } }),
  resetExchangeRate: () => request('/admin/exchange-rate/reset', { method: 'PATCH' }),
  // The append-only trail behind the current rate - cursor-paginated the same
  // way every other "Load more" list in the panel is.
  adminExchangeRateHistory: ({ limit, after } = {}) => {
    const params = new URLSearchParams();
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/admin/exchange-rate/history${qs ? `?${qs}` : ''}`);
  },
  adminCatalog: ({ search, categoryId, manufacturer, image, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (categoryId) params.set('categoryId', categoryId);
    if (manufacturer) params.set('manufacturer', manufacturer);
    // 'missing' | 'present' | 'approx' - the picture work list.
    if (image) params.set('image', image);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/admin/catalog${qs ? `?${qs}` : ''}`);
  },
  // Totals of the catalog's pictures and the companies with the most items still without one.
  adminCatalogImageStats: () => request('/admin/catalog/image-stats'),
  // Backs the Searchable Dropdown manufacturer filter on both Admin Products
  // and Admin Catalog - a type-ahead over the central catalog's distinct
  // manufacturer names, capped server-side (adminCatalog.service.js).
  searchAdminManufacturers: (search) =>
    request(`/admin/catalog/manufacturers${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  downloadCatalogTemplate: () => requestBlob('/admin/catalog/template'),
  // `confirmNewManufacturers` (names to create) and `manufacturerLinks`
  // ({ rawName: manufacturerId }) answer a previous report's newManufacturers.
  importCatalogExcel: (file, { confirmNewManufacturers, manufacturerLinks, mapping } = {}) =>
    requestUpload('/admin/catalog/import', file, {
      fields: {
        confirmNewManufacturers: confirmNewManufacturers ? JSON.stringify(confirmNewManufacturers) : undefined,
        manufacturerLinks: manufacturerLinks ? JSON.stringify(manufacturerLinks) : undefined,
        mapping: mapping ? JSON.stringify(mapping) : undefined,
      },
    }),
  // `confirmed` re-sends the identical body with ?confirm=true, to go through
  // with a rename the server first refused because it would restate the
  // medicine's name across every warehouse stocking it.
  updateCatalogItem: (id, changes, { confirmed = false } = {}) =>
    request(`/admin/catalog/${id}${confirmed ? '?confirm=true' : ''}`, {
      method: 'PATCH',
      body: changes,
    }),
  deactivateCatalogItem: (id) => request(`/admin/catalog/${id}`, { method: 'DELETE' }),
  // `search` (was `q`) at the HTTP boundary - unified with every other
  // text-search endpoint.
  warehouseCatalogSearch: (q) =>
    request(`/warehouse/catalog/search${q ? `?search=${encodeURIComponent(q)}` : ''}`),
  downloadWarehouseProductTemplate: () => requestBlob('/warehouse/products/template'),
  // `mapping` ({ headerKey: field }) is the column-mapping step's answer.
  importWarehouseProducts: (file, { mapping } = {}) =>
    requestUpload('/warehouse/products/import', file, {
      fields: { mapping: mapping ? JSON.stringify(mapping) : undefined },
    }),
  // The import results page.
  warehouseImports: ({ limit, after } = {}) => {
    const params = new URLSearchParams();
    if (limit !== undefined) params.set('limit', String(limit));
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/warehouse/products/imports${qs ? `?${qs}` : ''}`);
  },
  warehouseImport: (batchId) => request(`/warehouse/products/imports/${batchId}`),
  warehouseImportRows: (batchId, { bucket, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (bucket) params.set('bucket', bucket);
    if (limit !== undefined) params.set('limit', String(limit));
    if (after) params.set('after', after);
    return request(`/warehouse/products/imports/${batchId}/rows?${params.toString()}`);
  },
  resolveWarehouseImportRow: (batchId, rowId, body) =>
    request(`/warehouse/products/imports/${batchId}/rows/${rowId}/resolve`, { method: 'POST', body }),
  requestCatalogItemFromImportRow: (batchId, rowId, body) =>
    request(`/warehouse/products/imports/${batchId}/rows/${rowId}/request`, { method: 'POST', body }),
  warehouseCatalogSuggestions: ({ name, manufacturer }) => {
    const params = new URLSearchParams();
    if (name) params.set('name', name);
    if (manufacturer) params.set('manufacturer', manufacturer);
    return request(`/warehouse/catalog/suggestions?${params.toString()}`);
  },
  units: () => request('/units'),
  // The warehouse's own catalog requests (status, and the reason if rejected).
  warehouseCatalogRequests: ({ limit, after } = {}) => {
    const params = new URLSearchParams();
    if (limit !== undefined) params.set('limit', String(limit));
    if (after) params.set('after', after);
    return request(`/warehouse/catalog/requests?${params.toString()}`);
  },
  // Admin: catalog requests (catalog overhaul Phase 5.1).
  adminCatalogRequests: ({ status, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (limit !== undefined) params.set('limit', String(limit));
    if (after) params.set('after', after);
    return request(`/admin/catalog/requests?${params.toString()}`);
  },
  approveCatalogRequest: (id, body) => request(`/admin/catalog/requests/${id}/approve`, { method: 'POST', body }),
  mergeCatalogRequest: (id, masterProductId) =>
    request(`/admin/catalog/requests/${id}/merge`, { method: 'POST', body: { masterProductId } }),
  rejectCatalogRequest: (id, reason) =>
    request(`/admin/catalog/requests/${id}/reject`, { method: 'POST', body: { reason } }),
  // Admin: duplicate review (5.2).
  adminCatalogDuplicates: ({ limit, after } = {}) => {
    const params = new URLSearchParams();
    if (limit !== undefined) params.set('limit', String(limit));
    if (after) params.set('after', after);
    return request(`/admin/catalog/duplicates?${params.toString()}`);
  },
  resolveCatalogDuplicate: (id, body) => request(`/admin/catalog/duplicates/${id}/resolve`, { method: 'POST', body }),
  // Admin: the central image of a catalog item (5.3).
  uploadCatalogImage: (id, file) => {
    const formData = new FormData();
    formData.append('image', file);
    return requestFormData(`/admin/catalog/${id}/image`, formData);
  },
  clearCatalogImage: (id) => request(`/admin/catalog/${id}/image`, { method: 'DELETE' }),
  // Admin: manufacturers (5.4).
  adminManufacturers: ({ search, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (limit !== undefined) params.set('limit', String(limit));
    if (after) params.set('after', after);
    return request(`/admin/manufacturers?${params.toString()}`);
  },
  updateManufacturer: (id, changes) => request(`/admin/manufacturers/${id}`, { method: 'PATCH', body: changes }),
  mergeManufacturer: (targetId, sourceId) =>
    request(`/admin/manufacturers/${targetId}/merge`, { method: 'POST', body: { sourceId } }),
  uploadManufacturerLogo: (id, file) => {
    const formData = new FormData();
    formData.append('image', file);
    return requestFormData(`/admin/manufacturers/${id}/logo`, formData);
  },
  clearManufacturerLogo: (id) => request(`/admin/manufacturers/${id}/logo`, { method: 'DELETE' }),
  // Admin: categories - each with its catalog item and warehouse product
  // counts; rename; merge `sourceId` into `targetId`. A merge without
  // `confirmed` is refused with CATEGORY_MERGE_NEEDS_CONFIRMATION, whose
  // details carry how many items would move.
  adminCategories: () => request('/admin/categories'),
  updateCategory: (id, changes) => request(`/admin/categories/${id}`, { method: 'PATCH', body: changes }),
  mergeCategory: (targetId, sourceId, { confirmed = false } = {}) =>
    request(`/admin/categories/${targetId}/merge`, { method: 'POST', body: { sourceId, confirmed } }),
  warehouseDiscounts: () => request('/warehouse/discounts'),
  createWarehouseDiscount: (data) => request('/warehouse/discounts', { method: 'POST', body: data }),
  updateWarehouseDiscount: (id, changes) =>
    request(`/warehouse/discounts/${id}`, { method: 'PATCH', body: changes }),
  deleteWarehouseDiscount: (id) => request(`/warehouse/discounts/${id}`, { method: 'DELETE' }),
  // No args (the Discounts tab): every company name the warehouse has ever
  // imported, as plain strings. { inCatalog: true } (the catalog page's
  // company list): only companies with products in the catalog right now, as
  // { manufacturerAr, productCount } - see the backend controller for why
  // browsing needs the second list rather than the registry.
  warehouseManufacturers: ({ inCatalog } = {}) =>
    request(`/warehouse/manufacturers${inCatalog ? '?inCatalog=true' : ''}`),
  cashCustody: (warehouseId = null, query = {}) => request(`${warehouseId ? `/admin/collection-accounting/warehouses/${encodeURIComponent(warehouseId)}` : '/warehouse/collection-accounting'}/cash-reconciliation?${new URLSearchParams(query)}`),
  cashSnapshot: (warehouseId, snapshotId) => request(`${warehouseId ? `/admin/collection-accounting/warehouses/${encodeURIComponent(warehouseId)}` : '/warehouse/collection-accounting'}/cash-reconciliation/${encodeURIComponent(snapshotId)}`),
  cashOperation: (warehouseId, operation, resourceId, body) => {
    const base = warehouseId ? `/admin/collection-accounting/warehouses/${encodeURIComponent(warehouseId)}` : '/warehouse/collection-accounting';
    const encoded = encodeURIComponent(resourceId || '');
    const suffix = { reconcile: '/cash-reconciliation', receipt: '/feniq-receipts', receiptReview: `/feniq-receipts/${encoded}/review`,
      transfer: '/remittances', reversal: `/remittances/${encoded}/reversals`, review: `/remittances/${encoded}/review`,
      grant: '/actor-grants', revoke: `/actor-grants/${encoded}/revoke` }[operation];
    if (!suffix) throw new Error('Unknown cash operation');
    return request(base + suffix, { method: 'POST', body });
  },
  collectionAccounting: (query = {}) => request(`/warehouse/collection-accounting?${new URLSearchParams(query)}`),
  activateCollectionContract: (warehouseId, body) => request(`/admin/collection-accounting/warehouses/${encodeURIComponent(warehouseId)}/contracts`, { method: 'POST', body }),
  confirmCollectionSettlement: (warehouseId, body) => request(`/admin/collection-accounting/warehouses/${encodeURIComponent(warehouseId)}/settlements`, { method: 'POST', body }),
  adminCollectionAccounting: (warehouseId, query = {}) => request(`/admin/collection-accounting/warehouses/${encodeURIComponent(warehouseId)}?${new URLSearchParams(query)}`),
  dailyReceipts: (date) => request(`/warehouse/payments/receipts${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  accountantDashboard: (query = {}) => request(`/warehouse/balances/dashboard?${new URLSearchParams(query)}`),
  warehouseBalances: ({ limit, after, search, balanceState } = {}) => {
    const params = new URLSearchParams();
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    if (search) params.set('search', search);
    if (balanceState) params.set('balanceState', balanceState);
    const qs = params.toString();
    return request(`/warehouse/balances${qs ? `?${qs}` : ''}`);
  },
  warehouseBalanceDetail: (pharmacyId, range = {}) => request(`/warehouse/balances/${pharmacyId}?${new URLSearchParams(range)}`),
  // The owner's at-a-glance summary: today / week / month (or a custom
  // from-to) sales, collections, returns, plus outstanding debt right now.
  warehouseSummary: ({ period, from, to } = {}) => {
    const params = new URLSearchParams();
    if (period) params.set('period', period);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const qs = params.toString();
    return request(`/warehouse/balances/summary${qs ? `?${qs}` : ''}`);
  },
  // Money-Flow V2: commission owed to the platform for a period, and what the
  // warehouse nets after it. Read-only.
  warehouseSettlement: ({ from, to } = {}) => {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const qs = params.toString();
    return request(`/warehouse/settlement${qs ? `?${qs}` : ''}`);
  },
  // Money-Flow V2: payments are append-only. `updatePayment` / `deletePayment`
  // are gone - a mistake is corrected by reversing it, which keeps both the
  // original and the correction in the history.
  createPayment: (data) => request('/warehouse/payments', { method: 'POST', body: data }),
  reversePayment: (id, body) =>
    request(`/warehouse/payments/${id}/reverse`, { method: 'POST', body }),
  paymentProofs: (id, before = null) => request(`/warehouse/payments/${id}/proofs${before === null ? '' : `?before=${encodeURIComponent(before)}`}`),
  submitPaymentProof: (id, body) => request(`/warehouse/payments/${id}/proofs`, { method: 'POST', body }),
  reviewPaymentProof: (id, proofId, body) => request(`/warehouse/payments/${id}/proofs/${proofId}/review`, { method: 'POST', body }),
  warehouseSettings: () => request('/warehouse/settings'),
  // `requireDeliverySealPhoto` is optional - omitted keys are left untouched
  // server-side (warehouseSettings.service.js).
  // The warehouse's own loyalty discount: { enabled, tiers: [{ minSyp, discountSyp }] }.
  updateWarehouseLoyalty: ({ enabled, tiers, mode, revision }) =>
    request('/warehouse/settings/loyalty', { method: 'PUT', body: { enabled, tiers, mode, revision } }),
  updateWarehouseOrderLimits: ({ minOrderAmountUsd, maxOrderAmountUsd, requireDeliverySealPhoto, rateUsed }) =>
    request('/warehouse/settings', {
      method: 'PATCH',
      body: { minOrderAmountUsd, maxOrderAmountUsd, requireDeliverySealPhoto, rateUsed },
    }),
  warehouseBanners: ({ status, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/warehouse/banners${qs ? `?${qs}` : ''}`);
  },
  createWarehouseBanner: (formData) => requestFormData('/warehouse/banners', formData),
  updateWarehouseBanner: (id, changes) => request(`/warehouse/banners/${id}`, { method: 'PATCH', body: changes }),
  deleteWarehouseBanner: (id) => request(`/warehouse/banners/${id}`, { method: 'DELETE' }),
  // No `limit`: the full bucket for the given status - used by the
  // Dashboard's pending-count. Pass { status, limit, after } for the
  // Banners management page's own paginated view (status='all').
  adminBanners: (status, { limit, after } = {}) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/admin/banners${qs ? `?${qs}` : ''}`);
  },
  // --- Complaints -------------------------------------------------------
  // Admin: every complaint, newest first; pass { status } to filter. The
  // response also carries per-status `counts` for the filter pills.
  adminComplaints: ({ status, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/admin/complaints${qs ? `?${qs}` : ''}`);
  },
  adminComplaintDetail: (complaintId) => request(`/admin/complaints/${complaintId}`),
  respondToComplaint: (complaintId, { response, status }) =>
    request(`/admin/complaints/${complaintId}/respond`, {
      method: 'POST',
      body: { response, status },
    }),
  updateComplaintStatus: (complaintId, status) =>
    request(`/admin/complaints/${complaintId}/status`, { method: 'PATCH', body: { status } }),
  // Warehouse: only the complaints filed against the caller's own warehouse,
  // read-only. Pass { status } to filter (same enum as the admin queue).
  warehouseComplaints: ({ status, limit, after } = {}) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (limit) params.set('limit', limit);
    if (after) params.set('after', after);
    const qs = params.toString();
    return request(`/warehouse/complaints${qs ? `?${qs}` : ''}`);
  },
  warehouseComplaintDetail: (complaintId) => request(`/warehouse/complaints/${complaintId}`),

  createAdminBanner: (formData) => requestFormData('/admin/banners', formData),
  approveBanner: (bannerId) => request(`/admin/banners/${bannerId}/approve`, { method: 'PATCH' }),
  rejectBanner: (bannerId, rejectionNote) =>
    request(`/admin/banners/${bannerId}/reject`, { method: 'PATCH', body: { rejectionNote } }),
  deleteAdminBanner: (id) => request(`/admin/banners/${id}`, { method: 'DELETE' }),
  // `imageFile`, when given, replaces the banner's image too (allowed at any
  // status, including an already-approved banner) - sent as multipart, same
  // shape as createAdminBanner. Without it, this stays the plain JSON PATCH
  // it always was.
  updateAdminBanner: (id, changes, imageFile) => {
    if (imageFile) {
      const formData = new FormData();
      if (changes.title !== undefined) formData.append('title', changes.title);
      if (changes.startDate !== undefined) formData.append('startDate', changes.startDate);
      if (changes.endDate !== undefined) formData.append('endDate', changes.endDate);
      formData.append('image', imageFile);
      return requestFormData(`/admin/banners/${id}`, formData, 'PATCH');
    }
    return request(`/admin/banners/${id}`, { method: 'PATCH', body: changes });
  },
};
