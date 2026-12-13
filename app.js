/**
 * MKOMBOZI MEDICAL LABORATORY MANAGEMENT SYSTEM (MMLMS)
 * GitHub Pages Ready, Offline-First PWA (IndexedDB + Google Sheets + Direct NextSMS v2 Link)
 */

const DEFAULT_CONFIG = {
  labName: 'MKOMBOZI MEDICAL LABORATORY',
  labTagline: 'Accurate Diagnostics & Clinical Excellence',
  labAddress: 'Ipogolo, Iringa, Tanzania | Tel: +255 700 000 000',
  currency: 'TZS',
  dbName: 'MkomboziLIMS_DB_v1',
  dbVersion: 1,
  nextSmsBaseUrl: 'https://messaging-service.co.tz/link/sms/v2/text/single',
  nextSmsToken: '2e9d41076db05b5d1d2e825721d33d42',
  nextSmsFrom: 'LORDFATHER'
};

class LocalDB {
  constructor() {
    this.db = null;
    this.stores = [
      'settings', 'users', 'patients', 'catalogue', 'orders',
      'inventory', 'expenses', 'audit_logs', 'sync_queue'
    ];
  }

  async init() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DEFAULT_CONFIG.dbName, DEFAULT_CONFIG.dbVersion);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        this.stores.forEach((storeName) => {
          if (!db.objectStoreNames.contains(storeName)) {
            const keyPath = storeName === 'settings' ? 'key' : 'id';
            const store = db.createObjectStore(storeName, { keyPath });
            if (storeName === 'sync_queue') {
              store.createIndex('status', 'status', { unique: false });
            }
          }
        });
      };
      req.onsuccess = (e) => {
        this.db = e.target.result;
        resolve(this.db);
      };
      req.onerror = (e) => reject(e.target.error);
    });
  }

  async getAll(storeName) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async get(storeName, key) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async put(storeName, item) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).put(item);
      req.onsuccess = () => resolve(item);
      req.onerror = () => reject(req.error);
    });
  }

  async delete(storeName, key) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).delete(key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }
}

const App = {
  db: new LocalDB(),
  session: null,
  deferredPrompt: null,
  isSyncing: false,
  activeView: 'dashboard',

  ROLE_PERMISSIONS: {
    'Super Admin': [
      'dashboard', 'patients', 'clinical', 'specimens', 'results',
      'catalogue', 'billing', 'inventory', 'expenses', 'finance', 'users', 'admin'
    ],
    'Owner': [
      'dashboard', 'patients', 'results', 'catalogue', 'billing',
      'inventory', 'expenses', 'finance', 'users'
    ],
    'Laboratory Technician': [
      'dashboard', 'patients', 'clinical', 'specimens', 'results',
      'catalogue', 'billing', 'inventory'
    ]
  },

  NAV_ITEMS: [
    { id: 'dashboard', label: 'Dashboard', icon: '📊' },
    { id: 'patients', label: 'Patients & History', icon: '🧑‍⚕️' },
    { id: 'clinical', label: 'Clinical & Orders', icon: '🩺' },
    { id: 'specimens', label: 'Specimen Tracking', icon: '🧪' },
    { id: 'results', label: 'Results & Reports', icon: '📋' },
    { id: 'catalogue', label: 'Test Catalogue', icon: '🔬' },
    { id: 'billing', label: 'Payments & Receipts', icon: '💳' },
    { id: 'inventory', label: 'Inventory & Stock', icon: '📦' },
    { id: 'expenses', label: 'Business Expenses', icon: '🧾' },
    { id: 'finance', label: 'Financial Reports', icon: '📈' },
    { id: 'users', label: 'Users & Audit Logs', icon: '🔐' },
    { id: 'admin', label: 'Super Admin Control', icon: '⚙️' }
  ],

  async init() {
    await this.db.init();
    this.registerServiceWorker();
    this.bindGlobalEvents();
    await this.checkFirstTimeConfiguration();
    this.updateNetworkStatus();
    await this.refreshSyncBadge();

    setInterval(() => {
      if (navigator.onLine && this.session) this.syncWithCloud(true);
    }, 45000);
  },

  registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('Service Worker notice:', err);
      });
    }
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredPrompt = e;
      document.getElementById('installPwaBtn').classList.remove('hidden');
    });
  },

  async checkFirstTimeConfiguration() {
    const cloudCfg = await this.db.get('settings', 'cloud_config');
    const labCfg = await this.db.get('settings', 'lab_profile');

    if (labCfg) {
      document.getElementById('authLabName').textContent = labCfg.labName;
      document.getElementById('sidebarLabName').textContent = labCfg.labName;
      document.getElementById('sidebarLabTagline').textContent = labCfg.labTagline;
    }

    if (cloudCfg && cloudCfg.verified === true) {
      document.getElementById('initialSetupBox').classList.add('hidden');
      document.getElementById('loginBox').classList.remove('hidden');
    } else {
      document.getElementById('initialSetupBox').classList.remove('hidden');
      document.getElementById('loginBox').classList.add('hidden');
    }
  },

  normalizePhone(rawPhone) {
    let digits = String(rawPhone || '').replace(/\D/g, '');
    if (digits.startsWith('0') && digits.length === 10) {
      digits = '255' + digits.slice(1);
    }
    return digits;
  },

  async verifyAndSaveWebAppUrl(url, secretKey) {
    this.showLoader('Verifying Google Sheets Web App URL & syncing master records...');
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'VERIFY_AND_BOOTSTRAP',
          setupKey: secretKey,
          deviceId: this.getDeviceId()
        })
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || 'Verification failed');

      await this.db.put('settings', {
        key: 'cloud_config',
        webAppUrl: url,
        apiToken: data.apiToken,
        verified: true,
        mode: 'cloud',
        verifiedAt: new Date().toISOString()
      });

      if (data.bootstrap && Array.isArray(data.bootstrap.users) && data.bootstrap.users.length > 0) {
        await this.ingestCloudSnapshot(data.bootstrap);
      } else {
        await this.seedDefaultData(url, data.apiToken, 'cloud');
      }

      this.toast('Cloud database verified! Setup screen permanently locked.');
      await this.checkFirstTimeConfiguration();
    } catch (err) {
      this.toast('Connection failed: ' + err.message, true);
    } finally {
      this.hideLoader();
    }
  },

  async seedDefaultData(webAppUrl = '', apiToken = 'LOCAL-PREVIEW-TOKEN', mode = 'local') {
    await this.db.put('settings', {
      key: 'lab_profile',
      labName: DEFAULT_CONFIG.labName,
      labTagline: DEFAULT_CONFIG.labTagline,
      labAddress: DEFAULT_CONFIG.labAddress,
      currency: DEFAULT_CONFIG.currency
    });

    const defaultUsers = [
      { id: 'USR-001', name: 'System Super Admin', username: 'admin', passwordHash: await this.hashText('admin123'), role: 'Super Admin', active: true, updatedAt: new Date().toISOString() },
      { id: 'USR-002', name: 'Dr. Mkombozi (Owner)', username: 'owner', passwordHash: await this.hashText('owner123'), role: 'Owner', active: true, updatedAt: new Date().toISOString() },
      { id: 'USR-003', name: 'Amina Hassan (Lab Tech)', username: 'tech1', passwordHash: await this.hashText('tech123'), role: 'Laboratory Technician', active: true, updatedAt: new Date().toISOString() }
    ];
    for (const u of defaultUsers) await this.db.put('users', u);

    const defaultInventory = [
      { id: 'INV-001', code: 'RGT-MAL', name: 'Malaria Pf/Pan Rapid Cassette', category: 'Rapid Test Kits', qty: 140, reorderLevel: 30, unit: 'Tests', batch: 'B2026-A', expiryDate: '2027-06-30', updatedAt: new Date().toISOString() },
      { id: 'INV-002', code: 'RGT-CBC', name: 'Hematology Diluent & Lyse Pack', category: 'Hematology', qty: 18, reorderLevel: 20, unit: 'Tests', batch: 'H9921', expiryDate: '2026-12-28', updatedAt: new Date().toISOString() },
      { id: 'INV-003', code: 'RGT-GLU', name: 'Glucose Oxidase Reagent', category: 'Biochemistry', qty: 95, reorderLevel: 25, unit: 'Tests', batch: 'G4410', expiryDate: '2027-04-15', updatedAt: new Date().toISOString() },
      { id: 'INV-004', code: 'RGT-WID', name: 'Widal Typhoid Antigen Kit', category: 'Serology', qty: 60, reorderLevel: 15, unit: 'Tests', batch: 'W102', expiryDate: '2027-03-01', updatedAt: new Date().toISOString() },
      { id: 'INV-005', code: 'CON-EDTA', name: 'EDTA Purple Top Vacutainer Tubes', category: 'Consumables', qty: 300, reorderLevel: 50, unit: 'Pcs', batch: 'V881', expiryDate: '2028-01-15', updatedAt: new Date().toISOString() }
    ];
    for (const item of defaultInventory) await this.db.put('inventory', item);

    const defaultCatalogue = [
      { id: 'TST-001', code: 'MAL-RDT', name: 'Malaria Rapid Diagnostic Test (mRDT)', department: 'Parasitology', sampleType: 'Whole Blood (EDTA)', refRange: 'Negative', unit: 'Qualitative', price: 5000, inventoryId: 'INV-001', deductQty: 1, keywords: ['fever', 'chills', 'malaria', 'headache'], updatedAt: new Date().toISOString() },
      { id: 'TST-002', code: 'CBC-18', name: 'Complete Blood Count (FBP / CBC)', department: 'Hematology', sampleType: 'Whole Blood (EDTA)', refRange: 'WBC: 4.0-11.0 | Hb: 12.0-17.5', unit: 'x10^9/L | g/dL', price: 15000, inventoryId: 'INV-002', deductQty: 1, keywords: ['fever', 'fatigue', 'anemia', 'infection', 'weakness'], updatedAt: new Date().toISOString() },
      { id: 'TST-003', code: 'FBS-GLU', name: 'Fasting Blood Glucose (FBG)', department: 'Biochemistry', sampleType: 'Fluoride / Serum', refRange: '3.9 - 5.8', unit: 'mmol/L', price: 6000, inventoryId: 'INV-003', deductQty: 1, keywords: ['diabetes', 'thirst', 'polyuria', 'sugar', 'fatigue'], updatedAt: new Date().toISOString() },
      { id: 'TST-004', code: 'TYPH-IG', name: 'Typhoid / Widal Screening', department: 'Serology', sampleType: 'Serum', refRange: 'Non-Reactive (<1:80)', unit: 'Titre', price: 8000, inventoryId: 'INV-004', deductQty: 1, keywords: ['fever', 'abdominal', 'typhoid', 'stomach'], updatedAt: new Date().toISOString() },
      { id: 'TST-005', code: 'URIN-10', name: 'Urinalysis Complete (10 Parameters)', department: 'Microbiology', sampleType: 'Midstream Urine', refRange: 'Normal / Negative', unit: 'Panel', price: 5000, inventoryId: '', deductQty: 0, keywords: ['uti', 'dysuria', 'urine', 'burning', 'pain'], updatedAt: new Date().toISOString() }
    ];
    for (const test of defaultCatalogue) await this.db.put('catalogue', test);

    const samplePatient = {
      id: 'PT-100201',
      fullName: 'Baraka Mwalimu',
      age: 34,
      sex: 'Male',
      phone: '255767679553',
      address: 'Ipogolo, Iringa',
      createdAt: new Date().toISOString()
    };
    await this.db.put('patients', samplePatient);

    await this.db.put('orders', {
      id: 'ORD-500101',
      specimenBarcode: 'SPC-884120',
      patientId: samplePatient.id,
      patientName: samplePatient.fullName,
      patientPhone: samplePatient.phone,
      patientAgeSex: '34y / Male',
      clinicalNotes: 'Intermittent fever and headache for 2 days',
      tests: [{
        testId: 'TST-001', code: 'MAL-RDT', name: 'Malaria Rapid Diagnostic Test (mRDT)',
        department: 'Parasitology', sampleType: 'Whole Blood (EDTA)', refRange: 'Negative',
        unit: 'Qualitative', price: 5000, inventoryId: 'INV-001', deductQty: 1,
        resultValue: 'Negative', flag: 'Normal', notes: ''
      }],
      totalAmount: 5000,
      amountPaid: 5000,
      paymentMethod: 'Mobile Money (M-Pesa / Tigo Pesa / Airtel Money)',
      paymentStatus: 'Paid',
      specimenStatus: 'Completed',
      collectedBy: 'Amina Hassan (Lab Tech)',
      collectedAt: new Date().toISOString(),
      resultStatus: 'Approved',
      approvedBy: 'Dr. Mkombozi (Owner)',
      approvedAt: new Date().toISOString(),
      smsSent: false,
      createdAt: new Date().toISOString()
    });

    await this.db.put('settings', {
      key: 'cloud_config',
      webAppUrl,
      apiToken,
      verified: true,
      mode,
      verifiedAt: new Date().toISOString()
    });
  },

  async saveRecord(storeName, record, actionType = 'UPSERT') {
    const now = new Date().toISOString();
    record.updatedAt = now;
    record.deviceId = this.getDeviceId();

    await this.db.put(storeName, record);

    const queueItem = {
      id: 'SYNC-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      idempotencyKey: `${storeName}:${record.id}:${now}`,
      storeName,
      actionType,
      payload: record,
      status: 'PENDING',
      createdAt: now,
      attempts: 0
    };
    await this.db.put('sync_queue', queueItem);
    await this.refreshSyncBadge();

    if (navigator.onLine) {
      this.syncWithCloud(true);
    }
    return record;
  },

  async syncWithCloud(silent = false) {
    if (this.isSyncing || !navigator.onLine) return;
    const cloudCfg = await this.db.get('settings', 'cloud_config');
    if (!cloudCfg || !cloudCfg.webAppUrl) return;

    const allQueue = await this.db.getAll('sync_queue');
    const pending = allQueue.filter((q) => q.status === 'PENDING');
    if (pending.length === 0 && silent) return;

    this.isSyncing = true;
    if (!silent) this.showLoader(`Synchronizing ${pending.length} pending record(s) with Google Sheets...`);

    try {
      const res = await fetch(cloudCfg.webAppUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'SYNC_BATCH',
          apiToken: cloudCfg.apiToken,
          deviceId: this.getDeviceId(),
          operations: pending
        })
      });
      const result = await res.json();
      if (!result.ok) throw new Error(result.error || 'Sync rejected by server');

      const ackIds = new Set(result.acknowledgedIds || []);
      for (const item of pending) {
        if (ackIds.has(item.id)) {
          item.status = 'SYNCED';
          item.syncedAt = new Date().toISOString();
          await this.db.put('sync_queue', item);
        }
      }

      if (result.serverUpdates) {
        await this.ingestCloudSnapshot(result.serverUpdates);
      }

      await this.refreshSyncBadge();
      if (!silent) this.toast('Cloud synchronization completed.');
      if (this.session) this.renderCurrentView();
    } catch (err) {
      if (!silent) this.toast('Sync deferred (offline/server unreachable): ' + err.message, true);
    } finally {
      this.isSyncing = false;
      if (!silent) this.hideLoader();
    }
  },

  async ingestCloudSnapshot(snapshot) {
    const targetStores = ['users', 'patients', 'catalogue', 'orders', 'inventory', 'expenses', 'audit_logs'];
    for (const store of targetStores) {
      if (!Array.isArray(snapshot[store])) continue;
      for (const remoteRec of snapshot[store]) {
        const localRec = await this.db.get(store, remoteRec.id);
        if (!localRec || new Date(remoteRec.updatedAt) >= new Date(localRec.updatedAt)) {
          await this.db.put(store, remoteRec);
        }
      }
    }
  },

  async refreshSyncBadge() {
    const queue = await this.db.getAll('sync_queue');
    const pendingCount = queue.filter((q) => q.status === 'PENDING').length;
    const el = document.getElementById('pendingSyncCount');
    if (el) el.textContent = pendingCount;
  },

  async login(role, username, password) {
    const users = await this.db.getAll('users');
    const passHash = await this.hashText(password);
    const user = users.find(
      (u) => u.username.toLowerCase() === username.trim().toLowerCase() &&
             u.role === role &&
             u.passwordHash === passHash &&
             u.active !== false
    );

    if (!user) {
      this.toast('Invalid credentials, inactive account, or wrong role selected.', true);
      return;
    }

    this.session = user;
    await this.logAudit('LOGIN', `Signed in as ${user.name} (${user.role})`);

    document.getElementById('authScreen').classList.add('hidden');
    document.getElementById('appShell').classList.remove('hidden');

    document.getElementById('currentUserName').textContent = user.name;
    document.getElementById('currentUserRole').textContent = user.role;
    document.getElementById('userAvatar').textContent = user.name.slice(0, 2).toUpperCase();

    this.buildSidebarMenu();
    this.navigate('dashboard');
  },

  async logAudit(action, details) {
    const entry = {
      id: 'AUD-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5),
      timestamp: new Date().toISOString(),
      user: this.session ? `${this.session.name} (${this.session.role})` : 'System',
      action,
      details
    };
    await this.saveRecord('audit_logs', entry, 'INSERT');
  },

  buildSidebarMenu() {
    const allowed = this.ROLE_PERMISSIONS[this.session.role] || [];
    const nav = document.getElementById('sidebarNav');
    nav.innerHTML = this.NAV_ITEMS
      .filter((item) => allowed.includes(item.id))
      .map((item) => `
        <button class="nav-item" data-view="${item.id}" onclick="App.navigate('${item.id}')">
          <span>${item.icon}</span>
          <span>${item.label}</span>
        </button>
      `).join('');
  },

  navigate(viewId) {
    const allowed = this.ROLE_PERMISSIONS[this.session.role] || [];
    if (!allowed.includes(viewId)) {
      this.toast('Access denied for your role.', true);
      return;
    }

    document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    const target = document.getElementById(`view-${viewId}`);
    if (target) target.classList.remove('hidden');

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewId);
    });

    const navMeta = this.NAV_ITEMS.find((n) => n.id === viewId);
    document.getElementById('pageTitle').textContent = navMeta ? navMeta.label : 'Dashboard';
    document.getElementById('sidebar').classList.remove('open');

    this.activeView = viewId;
    this.renderCurrentView();
  },

  async renderCurrentView() {
    await this.updateInventoryAlertBell();
    switch (this.activeView) {
      case 'dashboard': return this.renderDashboard();
      case 'patients': return this.renderPatients();
      case 'clinical': return this.renderClinical();
      case 'specimens': return this.renderSpecimens();
      case 'results': return this.renderResults();
      case 'catalogue': return this.renderCatalogue();
      case 'billing': return this.renderBilling();
      case 'inventory': return this.renderInventory();
      case 'expenses': return this.renderExpenses();
      case 'finance': return this.renderFinance('daily');
      case 'users': return this.renderUsersAndLogs();
      case 'admin': return this.renderAdminPanel();
    }
  },

  async renderDashboard() {
    const [patients, orders, expenses, inventory] = await Promise.all([
      this.db.getAll('patients'),
      this.db.getAll('orders'),
      this.db.getAll('expenses'),
      this.db.getAll('inventory')
    ]);

    const today = new Date().toISOString().slice(0, 10);
    const todayRevenue = orders
      .filter((o) => (o.createdAt || '').startsWith(today))
      .reduce((sum, o) => sum + Number(o.amountPaid || 0), 0);
    const todayExpenses = expenses
      .filter((e) => e.date === today)
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);
    const pendingResults = orders.filter((o) => o.resultStatus !== 'Approved').length;
    const alerts = this.computeInventoryAlerts(inventory);

    document.getElementById('dashboardKpis').innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Today's Revenue</div>
        <div class="kpi-value">${this.fmtMoney(todayRevenue)}</div>
        <div class="kpi-sub">Registered Patients: ${patients.length}</div>
      </div>
      <div class="kpi-card navy">
        <div class="kpi-label">Today's Expenses</div>
        <div class="kpi-value">${this.fmtMoney(todayExpenses)}</div>
        <div class="kpi-sub">Net Today: ${this.fmtMoney(todayRevenue - todayExpenses)}</div>
      </div>
      <div class="kpi-card warning">
        <div class="kpi-label">Pending Lab Results</div>
        <div class="kpi-value">${pendingResults}</div>
        <div class="kpi-sub">Total Orders: ${orders.length}</div>
      </div>
      <div class="kpi-card ${alerts.length ? 'danger' : ''}">
        <div class="kpi-label">Stock & Expiry Alerts</div>
        <div class="kpi-value">${alerts.length}</div>
        <div class="kpi-sub">${alerts.length ? 'Action required' : 'All reagents healthy'}</div>
      </div>
    `;

    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      days.push(d.toISOString().slice(0, 10));
    }
    const maxVal = Math.max(
      10000,
      ...days.map((d) =>
        Math.max(
          orders.filter((o) => (o.createdAt || '').startsWith(d)).reduce((s, o) => s + Number(o.amountPaid || 0), 0),
          expenses.filter((e) => e.date === d).reduce((s, e) => s + Number(e.amount || 0), 0)
        )
      )
    );

    document.getElementById('revenueChartContainer').innerHTML = days.map((d) => {
      const rev = orders.filter((o) => (o.createdAt || '').startsWith(d)).reduce((s, o) => s + Number(o.amountPaid || 0), 0);
      const exp = expenses.filter((e) => e.date === d).reduce((s, e) => s + Number(e.amount || 0), 0);
      const revH = Math.round((rev / maxVal) * 145);
      const expH = Math.round((exp / maxVal) * 145);
      return `
        <div class="bar-col" title="${d}: Rev ${this.fmtMoney(rev)} | Exp ${this.fmtMoney(exp)}">
          <div class="bar-pair">
            <div class="bar-rev" style="height:${revH}px"></div>
            <div class="bar-exp" style="height:${expH}px"></div>
          </div>
          <span class="bar-label">${d.slice(5)}</span>
        </div>
      `;
    }).join('');

    document.getElementById('dashboardAlertsList').innerHTML = alerts.length
      ? alerts.slice(0, 6).map((a) => `
          <div class="order-summary-bar" style="margin-top:0.5rem;padding:0.55rem 0.8rem;">
            <span><strong>${this.escape(a.name)}</strong> (${this.escape(a.reason)})</span>
            <span class="pill ${a.severity === 'danger' ? 'pill-danger' : 'pill-warning'}">${a.badge}</span>
          </div>
        `).join('')
      : '<p class="muted-text">No low-stock or near-expiry reagents detected.</p>';

    const sorted = [...orders].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 8);
    document.getElementById('recentOrdersTable').innerHTML = sorted.length
      ? sorted.map((o) => `
          <tr>
            <td><strong>${o.id}</strong></td>
            <td>${this.escape(o.patientName)}</td>
            <td>${o.tests.map((t) => t.code).join(', ')}</td>
            <td><span class="pill pill-navy">${o.specimenStatus}</span></td>
            <td><span class="pill ${o.resultStatus === 'Approved' ? 'pill-success' : 'pill-warning'}">${o.resultStatus}</span></td>
            <td><span class="pill ${o.paymentStatus === 'Paid' ? 'pill-success' : 'pill-danger'}">${o.paymentStatus}</span></td>
            <td><button class="btn btn-sm btn-outline" onclick="App.navigate('results')">Open</button></td>
          </tr>
        `).join('')
      : '<tr><td colspan="7" class="muted-text">No laboratory orders yet.</td></tr>';
  },

  async renderPatients() {
    const q = (document.getElementById('patientSearchInput').value || '').toLowerCase();
    const [patients, orders] = await Promise.all([this.db.getAll('patients'), this.db.getAll('orders')]);

    const filtered = patients.filter((p) =>
      p.id.toLowerCase().includes(q) ||
      p.fullName.toLowerCase().includes(q) ||
      (p.phone || '').toLowerCase().includes(q)
    );

    document.getElementById('patientsTableBody').innerHTML = filtered.map((p) => {
      const visitCount = orders.filter((o) => o.patientId === p.id).length;
      return `
        <tr>
          <td><strong>${p.id}</strong></td>
          <td>${this.escape(p.fullName)}</td>
          <td>${p.age} yrs / ${p.sex}</td>
          <td>+${this.escape(this.normalizePhone(p.phone))}</td>
          <td><span class="pill pill-teal">${visitCount} visits</span></td>
          <td>${(p.createdAt || '').slice(0, 10)}</td>
          <td>
            <div class="btn-group">
              <button class="btn btn-sm btn-teal" onclick="App.startOrderForPatient('${p.id}')">+ Request Test</button>
              <button class="btn btn-sm btn-outline" onclick="App.viewPatientHistoryModal('${p.id}')">History</button>
            </div>
          </td>
        </tr>
      `;
    }).join('') || '<tr><td colspan="7" class="muted-text">No matching patients found.</td></tr>';
  },

  openNewPatientModal() {
    this.openModal(`
      <div class="modal-header">
        <h3>Register New Patient</h3>
        <button class="icon-btn" onclick="App.closeModal()">✕</button>
      </div>
      <form id="newPatientForm">
        <div class="form-group">
          <label>Full Name *</label>
          <input type="text" id="ptName" required placeholder="e.g. Neema Mwakyusa" />
        </div>
        <div class="grid-2">
          <div class="form-group">
            <label>Age (Years) *</label>
            <input type="number" id="ptAge" min="0" max="130" required />
          </div>
          <div class="form-group">
            <label>Sex *</label>
            <select id="ptSex" required>
              <option value="Female">Female</option>
              <option value="Male">Male</option>
            </select>
          </div>
        </div>
        <div class="form-group">
          <label>Mobile Phone (e.g. 255767679553 or 0767679553) *</label>
          <input type="tel" id="ptPhone" required placeholder="255767679553" />
        </div>
        <div class="form-group">
          <label>Residence / Address</label>
          <input type="text" id="ptAddress" placeholder="e.g. Ipogolo, Iringa" />
        </div>
        <button type="submit" class="btn btn-primary btn-block">Save Patient Record</button>
      </form>
    `);

    document.getElementById('newPatientForm').onsubmit = async (e) => {
      e.preventDefault();
      const patient = {
        id: 'PT-' + Date.now().toString().slice(-6),
        fullName: document.getElementById('ptName').value.trim(),
        age: Number(document.getElementById('ptAge').value),
        sex: document.getElementById('ptSex').value,
        phone: this.normalizePhone(document.getElementById('ptPhone').value),
        address: document.getElementById('ptAddress').value.trim(),
        createdAt: new Date().toISOString()
      };
      await this.saveRecord('patients', patient);
      await this.logAudit('PATIENT_REGISTER', `Registered ${patient.fullName} (${patient.id})`);
      this.closeModal();
      this.toast(`Patient ${patient.fullName} registered (${patient.id}).`);
      this.renderPatients();
    };
  },

  async viewPatientHistoryModal(patientId) {
    const [patient, orders] = await Promise.all([
      this.db.get('patients', patientId),
      this.db.getAll('orders')
    ]);
    const ptOrders = orders.filter((o) => o.patientId === patientId);

    this.openModal(`
      <div class="modal-header">
        <h3>Medical & Lab History: ${this.escape(patient.fullName)} (${patient.id})</h3>
        <button class="icon-btn" onclick="App.closeModal()">✕</button>
      </div>
      <p><strong>Age/Sex:</strong> ${patient.age}y / ${patient.sex} | <strong>Phone:</strong> +${this.normalizePhone(patient.phone)}</p>
      <hr style="margin:0.8rem 0;border-color:#E2E8F0;" />
      ${ptOrders.length ? ptOrders.map((o) => `
        <div class="card" style="box-shadow:none;background:#F8FAFC;">
          <div style="display:flex;justify-content:space-between;">
            <strong>Order ${o.id} (${o.createdAt.slice(0, 10)})</strong>
            <span class="pill ${o.resultStatus === 'Approved' ? 'pill-success' : 'pill-warning'}">${o.resultStatus}</span>
          </div>
          <p class="muted-text">Clinical Notes: ${this.escape(o.clinicalNotes || 'None')}</p>
          <ul style="margin:0.5rem 0 0 1.2rem;font-size:0.86rem;">
            ${o.tests.map((t) => `<li><strong>${t.name}:</strong> ${t.resultValue || 'Pending'} (${t.refRange})</li>`).join('')}
          </ul>
        </div>
      `).join('') : '<p class="muted-text">No previous laboratory visits recorded.</p>'}
    `);
  },

  async renderClinical(preselectedPatientId = null) {
    const [patients, catalogue] = await Promise.all([
      this.db.getAll('patients'),
      this.db.getAll('catalogue')
    ]);

    const ptSelect = document.getElementById('orderPatientSelect');
    ptSelect.innerHTML = '<option value="">-- Choose Registered Patient --</option>' +
      patients.map((p) => `<option value="${p.id}">${p.id} - ${this.escape(p.fullName)} (${p.age}y/${p.sex})</option>`).join('');

    if (preselectedPatientId) {
      ptSelect.value = preselectedPatientId;
      this.loadInlinePatientHistory(preselectedPatientId);
    }

    const checklist = document.getElementById('orderTestsChecklist');
    checklist.innerHTML = catalogue.map((t) => `
      <label class="check-item">
        <input type="checkbox" class="order-test-cb" value="${t.id}" data-price="${t.price}" />
        <span><strong>${t.code}</strong> - ${this.escape(t.name)} (${this.fmtMoney(t.price)})</span>
      </label>
    `).join('');

    const recalcTotal = () => {
      let sum = 0;
      document.querySelectorAll('.order-test-cb:checked').forEach((cb) => {
        sum += Number(cb.dataset.price || 0);
      });
      document.getElementById('orderTotalDisplay').textContent = this.fmtMoney(sum);
    };
    checklist.querySelectorAll('.order-test-cb').forEach((cb) => cb.addEventListener('change', recalcTotal));

    const symptomsInput = document.getElementById('clinicalSymptoms');
    symptomsInput.oninput = () => {
      const text = symptomsInput.value.toLowerCase();
      const matches = catalogue.filter((t) =>
        (t.keywords || []).some((kw) => text.includes(kw.toLowerCase()))
      );
      const chipsBox = document.getElementById('recommendedTestsChips');
      chipsBox.innerHTML = matches.length
        ? matches.map((m) => `
            <button type="button" class="test-chip" onclick="App.toggleOrderTestCheckbox('${m.id}')">
              + ${m.code}: ${this.escape(m.name)}
            </button>
          `).join('')
        : '<span class="muted-text">No specific keyword match; select tests below.</span>';
    };

    ptSelect.onchange = () => this.loadInlinePatientHistory(ptSelect.value);

    document.getElementById('clinicalOrderForm').onsubmit = async (e) => {
      e.preventDefault();
      const patientId = ptSelect.value;
      if (!patientId) return this.toast('Please select a patient.', true);

      const selectedIds = Array.from(document.querySelectorAll('.order-test-cb:checked')).map((cb) => cb.value);
      if (selectedIds.length === 0) return this.toast('Select at least one laboratory test.', true);

      const patient = await this.db.get('patients', patientId);
      const selectedTests = catalogue
        .filter((t) => selectedIds.includes(t.id))
        .map((t) => ({
          testId: t.id,
          code: t.code,
          name: t.name,
          department: t.department,
          sampleType: t.sampleType,
          refRange: t.refRange,
          unit: t.unit,
          price: Number(t.price),
          inventoryId: t.inventoryId,
          deductQty: Number(t.deductQty || 0),
          resultValue: '',
          flag: 'Normal',
          notes: ''
        }));

      const totalAmount = selectedTests.reduce((s, t) => s + t.price, 0);
      const orderId = 'ORD-' + Date.now().toString().slice(-6);
      const specimenBarcode = 'SPC-' + Math.floor(100000 + Math.random() * 900000);

      const newOrder = {
        id: orderId,
        specimenBarcode,
        patientId: patient.id,
        patientName: patient.fullName,
        patientPhone: this.normalizePhone(patient.phone),
        patientAgeSex: `${patient.age}y / ${patient.sex}`,
        clinicalNotes: symptomsInput.value.trim(),
        tests: selectedTests,
        totalAmount,
        amountPaid: 0,
        paymentMethod: 'Unpaid',
        paymentStatus: 'Unpaid',
        specimenStatus: 'Pending Collection',
        collectedBy: '',
        collectedAt: '',
        resultStatus: 'Pending Entry',
        approvedBy: '',
        approvedAt: '',
        smsSent: false,
        createdAt: new Date().toISOString()
      };

      await this.saveRecord('orders', newOrder);
      await this.logAudit('ORDER_CREATED', `Created order ${orderId} (${specimenBarcode}) for ${patient.fullName}`);
      this.toast(`Lab Order ${orderId} created! Barcode: ${specimenBarcode}`);
      e.target.reset();
      document.getElementById('orderTotalDisplay').textContent = this.fmtMoney(0);
      this.navigate('specimens');
    };
  },

  toggleOrderTestCheckbox(testId) {
    const cb = document.querySelector(`.order-test-cb[value="${testId}"]`);
    if (cb) {
      cb.checked = true;
      cb.dispatchEvent(new Event('change'));
    }
  },

  startOrderForPatient(patientId) {
    this.navigate('clinical');
    setTimeout(() => this.renderClinical(patientId), 50);
  },

  async loadInlinePatientHistory(patientId) {
    const box = document.getElementById('selectedPatientHistoryBox');
    if (!patientId) {
      box.innerHTML = '<p class="muted-text">Select a patient to view history.</p>';
      return;
    }
    const orders = (await this.db.getAll('orders')).filter((o) => o.patientId === patientId);
    box.innerHTML = orders.length
      ? orders.map((o) => `
          <div style="padding:0.65rem;border:1px solid #E2E8F0;border-radius:8px;margin-bottom:0.6rem;">
            <strong>${o.id}</strong> • ${o.createdAt.slice(0, 10)} • <span class="pill pill-teal">${o.resultStatus}</span>
            <div class="muted-text" style="margin-top:0.25rem;">Tests: ${o.tests.map((t) => `${t.code} (${t.resultValue || 'Pending'})`).join(', ')}</div>
          </div>
        `).join('')
      : '<p class="muted-text">First visit for this patient.</p>';
  },

  async renderSpecimens() {
    const q = (document.getElementById('specimenSearchInput').value || '').toLowerCase();
    const stageFilter = document.getElementById('specimenStatusFilter').value;
    const orders = await this.db.getAll('orders');

    const filtered = orders.filter((o) => {
      const matchText = o.specimenBarcode.toLowerCase().includes(q) ||
                        o.id.toLowerCase().includes(q) ||
                        o.patientName.toLowerCase().includes(q);
      const matchStage = stageFilter === 'ALL' || o.specimenStatus === stageFilter;
      return matchText && matchStage;
    });

    document.getElementById('specimensTableBody').innerHTML = filtered.map((o) => {
      const sampleTypes = [...new Set(o.tests.map((t) => t.sampleType))].join(', ');
      return `
        <tr>
          <td><strong>${o.specimenBarcode}</strong></td>
          <td>${o.id}</td>
          <td>${this.escape(o.patientName)}</td>
          <td>${this.escape(sampleTypes)}</td>
          <td>${o.collectedBy ? `${this.escape(o.collectedBy)}<br><small class="muted-text">${o.collectedAt.slice(0, 16).replace('T', ' ')}</small>` : '<span class="muted-text">Not collected</span>'}</td>
          <td><span class="pill pill-navy">${o.specimenStatus}</span></td>
          <td>
            <select onchange="App.updateSpecimenStage('${o.id}', this.value)" style="max-width:170px;">
              ${['Pending Collection', 'Collected', 'In Analysis', 'Completed', 'Rejected'].map((st) =>
                `<option value="${st}" ${o.specimenStatus === st ? 'selected' : ''}>${st}</option>`
              ).join('')}
            </select>
          </td>
        </tr>
      `;
    }).join('') || '<tr><td colspan="7" class="muted-text">No specimens found.</td></tr>';
  },

  async updateSpecimenStage(orderId, newStage) {
    const order = await this.db.get('orders', orderId);
    if (!order) return;
    order.specimenStatus = newStage;
    if (newStage === 'Collected' && !order.collectedBy) {
      order.collectedBy = this.session.name;
      order.collectedAt = new Date().toISOString();
    }
    await this.saveRecord('orders', order);
    await this.logAudit('SPECIMEN_UPDATE', `Specimen ${order.specimenBarcode} set to ${newStage}`);
    this.toast(`Specimen ${order.specimenBarcode} → ${newStage}`);
    this.renderSpecimens();
  },

  async renderResults() {
    const q = (document.getElementById('resultsSearchInput').value || '').toLowerCase();
    const st = document.getElementById('resultsStatusFilter').value;
    const orders = await this.db.getAll('orders');

    const filtered = orders.filter((o) => {
      const matchQ = o.id.toLowerCase().includes(q) || o.patientName.toLowerCase().includes(q);
      const matchSt = st === 'ALL' || o.resultStatus === st;
      return matchQ && matchSt;
    });

    document.getElementById('resultsTableBody').innerHTML = filtered.map((o) => `
      <tr>
        <td><strong>${o.id}</strong><br><small class="muted-text">${o.specimenBarcode}</small></td>
        <td>${this.escape(o.patientName)}<br><small class="muted-text">+${this.normalizePhone(o.patientPhone)}</small></td>
        <td>${o.tests.map((t) => t.name).join('<br>')}</td>
        <td><span class="pill ${o.resultStatus === 'Approved' ? 'pill-success' : 'pill-warning'}">${o.resultStatus}</span></td>
        <td>${o.approvedBy ? `${this.escape(o.approvedBy)}<br><small class="muted-text">${o.approvedAt.slice(0, 10)}</small>` : '-'}</td>
        <td>
          <div class="btn-group">
            <button class="btn btn-sm btn-primary" onclick="App.openResultEntryModal('${o.id}')">
              ${o.resultStatus === 'Approved' ? 'View / Edit' : 'Enter & Approve'}
            </button>
            ${o.resultStatus === 'Approved' ? `
              <button class="btn btn-sm btn-teal" onclick="App.printLabReportPDF('${o.id}')">📄 PDF</button>
              <button class="btn btn-sm btn-outline" onclick="App.printThermalResult('${o.id}', '58mm')">🖨 58mm</button>
              <button class="btn btn-sm btn-outline" onclick="App.printThermalResult('${o.id}', '80mm')">🖨 80mm</button>
              <button class="btn btn-sm btn-outline" onclick="App.sendSmsReportLink('${o.id}')">
                ${o.smsSent ? '✓ SMS Sent' : '📲 SMS'}
              </button>
            ` : ''}
          </div>
        </td>
      </tr>
    `).join('') || '<tr><td colspan="6" class="muted-text">No orders match filter.</td></tr>';
  },

  async openResultEntryModal(orderId) {
    const order = await this.db.get('orders', orderId);
    if (!order) return;

    this.openModal(`
      <div class="modal-header">
        <h3>Laboratory Results: ${order.id} — ${this.escape(order.patientName)}</h3>
        <button class="icon-btn" onclick="App.closeModal()">✕</button>
      </div>
      <form id="resultEntryForm">
        ${order.tests.map((t, idx) => `
          <div class="card" style="box-shadow:none;background:#F8FAFC;padding:0.9rem;">
            <strong>${t.code} — ${this.escape(t.name)}</strong>
            <small class="muted-text" style="display:block;margin-bottom:0.5rem;">Reference: ${this.escape(t.refRange)} (${this.escape(t.unit)})</small>
            <div class="grid-2">
              <div class="form-group">
                <label>Observed Result *</label>
                <input type="text" name="res_${idx}" value="${this.escape(t.resultValue)}" required placeholder="Enter value..." />
              </div>
              <div class="form-group">
                <label>Interpretation Flag</label>
                <select name="flag_${idx}">
                  ${['Normal', 'High', 'Low', 'Positive', 'Negative', 'Critical'].map((f) =>
                    `<option value="${f}" ${t.flag === f ? 'selected' : ''}>${f}</option>`
                  ).join('')}
                </select>
              </div>
            </div>
          </div>
        `).join('')}
        <div class="btn-group" style="justify-content:flex-end;">
          <button type="button" class="btn btn-outline" id="saveDraftResultBtn">Save Draft</button>
          <button type="submit" class="btn btn-teal">✓ Approve & Finalize Results</button>
        </div>
      </form>
    `);

    const collectValues = () => {
      order.tests.forEach((t, idx) => {
        t.resultValue = document.querySelector(`[name="res_${idx}"]`).value.trim();
        t.flag = document.querySelector(`[name="flag_${idx}"]`).value;
      });
    };

    document.getElementById('saveDraftResultBtn').onclick = async () => {
      collectValues();
      order.resultStatus = 'Draft Saved';
      await this.saveRecord('orders', order);
      this.closeModal();
      this.toast('Result draft saved.');
      this.renderResults();
    };

    document.getElementById('resultEntryForm').onsubmit = async (e) => {
      e.preventDefault();
      collectValues();
      const wasAlreadyApproved = order.resultStatus === 'Approved';

      order.resultStatus = 'Approved';
      order.specimenStatus = 'Completed';
      order.approvedBy = this.session.name;
      order.approvedAt = new Date().toISOString();

      if (!wasAlreadyApproved) {
        for (const t of order.tests) {
          if (t.inventoryId && t.deductQty > 0) {
            const stockItem = await this.db.get('inventory', t.inventoryId);
            if (stockItem) {
              stockItem.qty = Math.max(0, Number(stockItem.qty) - Number(t.deductQty));
              await this.saveRecord('inventory', stockItem);
            }
          }
        }
      }

      await this.saveRecord('orders', order);
      await this.logAudit('RESULT_APPROVED', `Approved results for ${order.id} & deducted linked reagents.`);
      this.closeModal();
      this.toast('Results approved & inventory automatically updated!');
      this.renderResults();
    };
  },

  getMicroscopeSvg(size = 28, darkInk = false) {
    const primary = darkInk ? '#0A2540' : '#FFFFFF';
    const accent = '#0D9488';
    return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" style="vertical-align:middle;">
      <rect x="12" y="54" width="40" height="5" rx="2.5" fill="${primary}"/>
      <path d="M40 48C47 44 49 34 44 27L39 30" stroke="${accent}" stroke-width="5" stroke-linecap="round"/>
      <rect x="24" y="10" width="9" height="22" rx="2" transform="rotate(-24 24 10)" fill="${primary}"/>
      <rect x="21" y="6" width="11" height="4" rx="1.5" transform="rotate(-24 21 6)" fill="${accent}"/>
      <line x1="17" y1="39" x2="36" y2="39" stroke="${primary}" stroke-width="4" stroke-linecap="round"/>
      <circle cx="43" cy="28" r="3.5" fill="${primary}"/>
    </svg>`;
  },

  triggerPrintWithCleanup(modeClass) {
    document.body.className = modeClass;
    const cleanup = () => {
      document.body.className = '';
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    setTimeout(() => window.print(), 60);
  },

  async printLabReportPDF(orderId) {
    const [order, labCfg] = await Promise.all([
      this.db.get('orders', orderId),
      this.db.get('settings', 'lab_profile')
    ]);
    const lab = labCfg || DEFAULT_CONFIG;
    const verifyHash = btoa(`${order.id}|${order.patientId}|${order.approvedAt}`).slice(0, 16).toUpperCase();

    document.getElementById('printArea').innerHTML = `
      <div style="border-bottom:3px solid #0A2540;padding-bottom:12px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;">
        <div style="display:flex;align-items:center;gap:12px;">
          ${this.getMicroscopeSvg(46, true)}
          <div>
            <h1 style="color:#0A2540;font-size:20px;margin:0;">${this.escape(lab.labName)}</h1>
            <p style="color:#0D9488;font-weight:bold;margin:2px 0;">${this.escape(lab.labTagline)}</p>
            <p style="font-size:11px;color:#475569;">${this.escape(lab.labAddress)}</p>
          </div>
        </div>
        <div style="text-align:right;font-size:11px;">
          <strong>OFFICIAL LABORATORY REPORT</strong><br/>
          Report ID: ${order.id}<br/>
          Specimen: ${order.specimenBarcode}<br/>
          Verification: <code>${verifyHash}</code>
        </div>
      </div>

      <table style="width:100%;border-collapse:collapse;margin-bottom:16px;font-size:12px;background:#F8FAFC;">
        <tr>
          <td style="padding:8px;border:1px solid #CBD5E1;"><strong>Patient Name:</strong> ${this.escape(order.patientName)}</td>
          <td style="padding:8px;border:1px solid #CBD5E1;"><strong>Patient ID:</strong> ${order.patientId}</td>
        </tr>
        <tr>
          <td style="padding:8px;border:1px solid #CBD5E1;"><strong>Age / Sex:</strong> ${this.escape(order.patientAgeSex)}</td>
          <td style="padding:8px;border:1px solid #CBD5E1;"><strong>Date Reported:</strong> ${(order.approvedAt || '').slice(0, 16).replace('T', ' ')}</td>
        </tr>
      </table>

      <table style="width:100%;border-collapse:collapse;margin-bottom:20px;font-size:12.5px;">
        <thead>
          <tr style="background:#0A2540;color:#FFFFFF;">
            <th style="padding:8px;text-align:left;border:1px solid #0A2540;">Test Parameter</th>
            <th style="padding:8px;text-align:left;border:1px solid #0A2540;">Result</th>
            <th style="padding:8px;text-align:left;border:1px solid #0A2540;">Flag</th>
            <th style="padding:8px;text-align:left;border:1px solid #0A2540;">Reference Range</th>
            <th style="padding:8px;text-align:left;border:1px solid #0A2540;">Units</th>
          </tr>
        </thead>
        <tbody>
          ${order.tests.map((t) => `
            <tr>
              <td style="padding:8px;border:1px solid #CBD5E1;"><strong>${this.escape(t.name)}</strong></td>
              <td style="padding:8px;border:1px solid #CBD5E1;font-weight:bold;font-size:13.5px;">${this.escape(t.resultValue)}</td>
              <td style="padding:8px;border:1px solid #CBD5E1;font-weight:bold;">${this.escape(t.flag)}</td>
              <td style="padding:8px;border:1px solid #CBD5E1;">${this.escape(t.refRange)}</td>
              <td style="padding:8px;border:1px solid #CBD5E1;">${this.escape(t.unit)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>

      <div style="margin-top:28px;display:flex;justify-content:space-between;font-size:12px;">
        <div><strong>Clinical Notes:</strong> ${this.escape(order.clinicalNotes || 'N/A')}</div>
        <div style="text-align:right;">
          ____________________________________<br/>
          <strong>Verified By:</strong> ${this.escape(order.approvedBy)}<br/>
          Licensed Medical Laboratory Scientist
        </div>
      </div>
    `;
    this.triggerPrintWithCleanup('print-a4');
  },

  async printThermalReceipt(orderId, widthClass = '80mm') {
    const [order, labCfg] = await Promise.all([
      this.db.get('orders', orderId),
      this.db.get('settings', 'lab_profile')
    ]);
    const lab = labCfg || DEFAULT_CONFIG;
    document.getElementById('printArea').innerHTML = `
      <div style="text-align:center;border-bottom:2px dashed #000;padding-bottom:6px;margin-bottom:6px;">
        ${this.getMicroscopeSvg(26, true)}<br/>
        <strong style="font-size:14px;">${this.escape(lab.labName)}</strong><br/>
        <span style="font-size:11px;">${this.escape(lab.labAddress)}</span><br/>
        <strong style="font-size:12px;">PAYMENT RECEIPT</strong>
      </div>
      <div style="font-size:12px;">
        <strong>Receipt #:</strong> ${order.id}<br/>
        <strong>Date:</strong> ${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}<br/>
        <strong>Patient:</strong> ${this.escape(order.patientName)}<br/>
        <strong>Method:</strong> ${this.escape(order.paymentMethod)}
      </div>
      <hr style="border:none;border-top:2px dashed #000;margin:6px 0;" />
      ${order.tests.map((t) => `
        <div style="display:flex;justify-content:space-between;margin:3px 0;font-size:12.5px;">
          <span><strong>${t.code}</strong></span>
          <span><strong>${Number(t.price).toLocaleString()}</strong></span>
        </div>
      `).join('')}
      <hr style="border:none;border-top:2px dashed #000;margin:6px 0;" />
      <div style="display:flex;justify-content:space-between;font-size:14px;font-weight:bold;">
        <span>TOTAL:</span><span>${this.fmtMoney(order.totalAmount)}</span>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:13px;">
        <span>PAID:</span><span>${this.fmtMoney(order.amountPaid)}</span>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:13px;">
        <span>BALANCE:</span><span>${this.fmtMoney(Math.max(0, order.totalAmount - order.amountPaid))}</span>
      </div>
      <div style="text-align:center;margin-top:8px;border-top:2px dashed #000;padding-top:6px;font-size:11.5px;">
        Thank you for choosing<br/><strong>${this.escape(lab.labName)}</strong>
      </div>
    `;
    this.triggerPrintWithCleanup(`print-${widthClass}`);
  },

  async printThermalResult(orderId, widthClass = '80mm') {
    const [order, labCfg] = await Promise.all([
      this.db.get('orders', orderId),
      this.db.get('settings', 'lab_profile')
    ]);
    const lab = labCfg || DEFAULT_CONFIG;
    document.getElementById('printArea').innerHTML = `
      <div style="text-align:center;border-bottom:2px dashed #000;padding-bottom:6px;margin-bottom:6px;">
        ${this.getMicroscopeSvg(26, true)}<br/>
        <strong style="font-size:14px;">${this.escape(lab.labName)}</strong><br/>
        <strong style="font-size:12px;">LABORATORY RESULTS</strong>
      </div>
      <div style="font-size:12px;">
        <strong>Order:</strong> ${order.id} (${order.specimenBarcode})<br/>
        <strong>Patient:</strong> ${this.escape(order.patientName)} (${order.patientAgeSex})<br/>
        <strong>Date:</strong> ${(order.approvedAt || '').slice(0, 16).replace('T', ' ')}
      </div>
      <hr style="border:none;border-top:2px dashed #000;margin:6px 0;" />
      ${order.tests.map((t) => `
        <div style="margin-bottom:8px;padding-bottom:6px;border-bottom:1px dotted #000;">
          <div style="font-size:13px;font-weight:bold;">${this.escape(t.name)}</div>
          <div style="font-size:15px;font-weight:900;margin:2px 0;">
            RESULT: ${this.escape(t.resultValue)} (${t.flag})
          </div>
          <div style="font-size:11.5px;">Ref: ${this.escape(t.refRange)} ${this.escape(t.unit)}</div>
        </div>
      `).join('')}
      <div style="margin-top:6px;font-size:12px;">
        <strong>Verified By:</strong> ${this.escape(order.approvedBy)}
      </div>
    `;
    this.triggerPrintWithCleanup(`print-${widthClass}`);
  },

  async sendSmsReportLink(orderId) {
    const cloudCfg = await this.db.get('settings', 'cloud_config');
    const order = await this.db.get('orders', orderId);
    if (!order) return;

    // Fetch patient's latest phone number automatically
    const patient = await this.db.get('patients', order.patientId);
    const resolvedPhone = this.normalizePhone((patient && patient.phone) || order.patientPhone);
    if (!resolvedPhone) {
      return this.toast('Patient phone number is missing. Update the patient profile first.', true);
    }
    order.patientPhone = resolvedPhone;

    if (!navigator.onLine) {
      return this.toast('Internet connection required to send NextSMS.', true);
    }

    this.showLoader(`Sending test results SMS to +${resolvedPhone} via NextSMS...`);
    try {
      // Sync order to Google Sheets first if Web App URL is configured so the hosted report link is live
      if (cloudCfg && cloudCfg.webAppUrl) {
        await this.saveRecord('orders', order);
        await this.syncWithCloud(true);
      }

      // Build the result link (if Web App URL is configured) + readable test result summary
      const reportToken = btoa(`${order.id}:${order.patientId}:${Date.now()}`);
      const resultsLink = (cloudCfg && cloudCfg.webAppUrl)
        ? `${cloudCfg.webAppUrl}?reportToken=${encodeURIComponent(reportToken)}&orderId=${encodeURIComponent(order.id)}`
        : '';

      const resultsSummary = order.tests
        .map((t) => `${t.code}: ${t.resultValue} (${t.flag})`)
        .join(', ');

      const smsText = resultsLink
        ? `Mkombozi Medical Lab - ${order.patientName} (${order.id}) Results: ${resultsSummary} | View PDF: ${resultsLink}`
        : `Mkombozi Medical Lab - ${order.patientName} (${order.id}) Results: ${resultsSummary}`;

      // Direct NextSMS v2 link call with patient's phone and result link/readings
      const nextSmsUrl = `${DEFAULT_CONFIG.nextSmsBaseUrl}`
        + `?token=${encodeURIComponent(DEFAULT_CONFIG.nextSmsToken)}`
        + `&from=${encodeURIComponent(DEFAULT_CONFIG.nextSmsFrom)}`
        + `&to=${encodeURIComponent(resolvedPhone)}`
        + `&text=${encodeURIComponent(smsText)}`;

      await fetch(nextSmsUrl, { method: 'GET', mode: 'no-cors' });

      order.smsSent = true;
      order.smsSentAt = new Date().toISOString();
      await this.saveRecord('orders', order);
      await this.logAudit('NEXTSMS_SENT', `Sent results SMS to +${resolvedPhone} for ${order.id}`);
      this.toast(`Results SMS sent to +${resolvedPhone} via NextSMS!`);
      this.renderResults();
    } catch (err) {
      this.toast('SMS Error: ' + err.message, true);
    } finally {
      this.hideLoader();
    }
  },

  async renderCatalogue() {
    const q = (document.getElementById('catalogueSearchInput').value || '').toLowerCase();
    const [catalogue, inventory] = await Promise.all([
      this.db.getAll('catalogue'),
      this.db.getAll('inventory')
    ]);
    const invMap = Object.fromEntries(inventory.map((i) => [i.id, i.name]));

    const filtered = catalogue.filter((t) =>
      t.code.toLowerCase().includes(q) ||
      t.name.toLowerCase().includes(q) ||
      t.department.toLowerCase().includes(q)
    );

    document.getElementById('catalogueTableBody').innerHTML = filtered.map((t) => `
      <tr>
        <td><strong>${this.escape(t.code)}</strong></td>
        <td>${this.escape(t.name)}</td>
        <td>${this.escape(t.department)}</td>
        <td>${this.escape(t.sampleType)}</td>
        <td>${this.escape(t.refRange)} (${this.escape(t.unit)})</td>
        <td><strong>${this.fmtMoney(t.price)}</strong></td>
        <td>${t.inventoryId ? `${this.escape(invMap[t.inventoryId] || t.inventoryId)} (-${t.deductQty})` : '<span class="muted-text">None</span>'}</td>
        <td><button class="btn btn-sm btn-outline" onclick="App.openTestModal('${t.id}')">Edit</button></td>
      </tr>
    `).join('');
  },

  async openTestModal(testId = null) {
    const [existing, inventory] = await Promise.all([
      testId ? this.db.get('catalogue', testId) : Promise.resolve(null),
      this.db.getAll('inventory')
    ]);
    const t = existing || { code: '', name: '', department: 'Hematology', sampleType: 'Whole Blood', refRange: '', unit: '', price: 5000, inventoryId: '', deductQty: 1, keywords: [] };

    this.openModal(`
      <div class="modal-header">
        <h3>${existing ? 'Edit Laboratory Test' : 'Add Laboratory Test'}</h3>
        <button class="icon-btn" onclick="App.closeModal()">✕</button>
      </div>
      <form id="testCatalogueForm">
        <div class="grid-2">
          <div class="form-group"><label>Test Code *</label><input id="tCode" value="${this.escape(t.code)}" required /></div>
          <div class="form-group"><label>Department *</label><input id="tDept" value="${this.escape(t.department)}" required /></div>
        </div>
        <div class="form-group"><label>Test Name *</label><input id="tName" value="${this.escape(t.name)}" required /></div>
        <div class="grid-2">
          <div class="form-group"><label>Specimen Type *</label><input id="tSample" value="${this.escape(t.sampleType)}" required /></div>
          <div class="form-group"><label>Price (TZS) *</label><input type="number" id="tPrice" value="${t.price}" required /></div>
        </div>
        <div class="grid-2">
          <div class="form-group"><label>Reference Range *</label><input id="tRef" value="${this.escape(t.refRange)}" required /></div>
          <div class="form-group"><label>Unit *</label><input id="tUnit" value="${this.escape(t.unit)}" required /></div>
        </div>
        <div class="grid-2">
          <div class="form-group">
            <label>Linked Inventory Reagent (Auto-Deduct)</label>
            <select id="tInvId">
              <option value="">-- No Auto-Deduction --</option>
              ${inventory.map((i) => `<option value="${i.id}" ${t.inventoryId === i.id ? 'selected' : ''}>${this.escape(i.name)}</option>`).join('')}
            </select>
          </div>
          <div class="form-group"><label>Qty Deducted per Test</label><input type="number" id="tDeduct" min="0" value="${t.deductQty}" /></div>
        </div>
        <div class="form-group"><label>Clinical Recommendation Keywords (comma separated)</label><input id="tKeywords" value="${(t.keywords || []).join(', ')}" /></div>
        <button type="submit" class="btn btn-primary btn-block">Save Test to Catalogue</button>
      </form>
    `);

    document.getElementById('testCatalogueForm').onsubmit = async (e) => {
      e.preventDefault();
      const record = {
        id: existing ? existing.id : 'TST-' + Date.now().toString().slice(-5),
        code: document.getElementById('tCode').value.trim().toUpperCase(),
        name: document.getElementById('tName').value.trim(),
        department: document.getElementById('tDept').value.trim(),
        sampleType: document.getElementById('tSample').value.trim(),
        refRange: document.getElementById('tRef').value.trim(),
        unit: document.getElementById('tUnit').value.trim(),
        price: Number(document.getElementById('tPrice').value),
        inventoryId: document.getElementById('tInvId').value,
        deductQty: Number(document.getElementById('tDeduct').value || 0),
        keywords: document.getElementById('tKeywords').value.split(',').map((s) => s.trim()).filter(Boolean)
      };
      await this.saveRecord('catalogue', record);
      this.closeModal();
      this.toast(`Test ${record.code} saved.`);
      this.renderCatalogue();
    };
  },

  async renderBilling() {
    const q = (document.getElementById('billingSearchInput').value || '').toLowerCase();
    const st = document.getElementById('paymentFilterSelect').value;
    const orders = await this.db.getAll('orders');

    const filtered = orders.filter((o) => {
      const matchQ = o.id.toLowerCase().includes(q) || o.patientName.toLowerCase().includes(q);
      const matchSt = st === 'ALL' || o.paymentStatus === st;
      return matchQ && matchSt;
    });

    document.getElementById('billingTableBody').innerHTML = filtered.map((o) => `
      <tr>
        <td><strong>${o.id}</strong></td>
        <td>${(o.createdAt || '').slice(0, 10)}</td>
        <td>${this.escape(o.patientName)}</td>
        <td>${this.fmtMoney(o.totalAmount)}</td>
        <td><strong>${this.fmtMoney(o.amountPaid)}</strong></td>
        <td>${this.escape(o.paymentMethod)}</td>
        <td><span class="pill ${o.paymentStatus === 'Paid' ? 'pill-success' : (o.paymentStatus === 'Partial' ? 'pill-warning' : 'pill-danger')}">${o.paymentStatus}</span></td>
        <td>
          <div class="btn-group">
            <button class="btn btn-sm btn-teal" onclick="App.openPaymentModal('${o.id}')">Receive Payment</button>
            <button class="btn btn-sm btn-outline" onclick="App.printThermalReceipt('${o.id}', '58mm')">🖨 58mm</button>
            <button class="btn btn-sm btn-outline" onclick="App.printThermalReceipt('${o.id}', '80mm')">🖨 80mm</button>
          </div>
        </td>
      </tr>
    `).join('');
  },

  async openPaymentModal(orderId) {
    const order = await this.db.get('orders', orderId);
    const balance = Math.max(0, Number(order.totalAmount) - Number(order.amountPaid || 0));

    this.openModal(`
      <div class="modal-header">
        <h3>Receive Payment — ${order.id}</h3>
        <button class="icon-btn" onclick="App.closeModal()">✕</button>
      </div>
      <p><strong>Patient:</strong> ${this.escape(order.patientName)} | <strong>Balance Due:</strong> ${this.fmtMoney(balance)}</p>
      <form id="paymentForm" class="mt-1">
        <div class="form-group">
          <label>Payment Channel *</label>
          <select id="payMethod" required>
            <option value="Cash">Cash</option>
            <option value="Mobile Money (M-Pesa / Tigo Pesa / Airtel Money)">Mobile Money (M-Pesa / Tigo Pesa / Airtel Money)</option>
            <option value="Bank Transfer / POS Card">Bank Transfer / POS Card</option>
          </select>
        </div>
        <div class="form-group">
          <label>Amount Received (TZS) *</label>
          <input type="number" id="payAmount" min="1" max="${balance}" value="${balance}" required />
        </div>
        <div class="form-group">
          <label>Transaction Reference (Optional)</label>
          <input type="text" id="payRef" placeholder="e.g. M-Pesa Ref QK92..." />
        </div>
        <button type="submit" class="btn btn-teal btn-block">Confirm Payment</button>
      </form>
    `);

    document.getElementById('paymentForm').onsubmit = async (e) => {
      e.preventDefault();
      const added = Number(document.getElementById('payAmount').value);
      order.amountPaid = Number(order.amountPaid || 0) + added;
      order.paymentMethod = document.getElementById('payMethod').value;
      order.paymentRef = document.getElementById('payRef').value.trim();
      order.paymentStatus = order.amountPaid >= order.totalAmount ? 'Paid' : 'Partial';

      await this.saveRecord('orders', order);
      await this.logAudit('PAYMENT_RECEIVED', `Received ${this.fmtMoney(added)} via ${order.paymentMethod} for ${order.id}`);
      this.closeModal();
      this.toast('Payment recorded.');
      this.renderBilling();
    };
  },

  computeInventoryAlerts(inventory) {
    const alerts = [];
    const now = new Date();
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;

    for (const item of inventory) {
      if (Number(item.qty) <= Number(item.reorderLevel)) {
        alerts.push({
          id: item.id,
          name: item.name,
          reason: `Only ${item.qty} ${item.unit} left (Min: ${item.reorderLevel})`,
          badge: 'LOW STOCK',
          severity: Number(item.qty) === 0 ? 'danger' : 'warning'
        });
      }
      if (item.expiryDate) {
        const exp = new Date(item.expiryDate);
        if (exp <= now) {
          alerts.push({ id: item.id, name: item.name, reason: `Expired on ${item.expiryDate}`, badge: 'EXPIRED', severity: 'danger' });
        } else if (exp - now <= thirtyDaysMs) {
          alerts.push({ id: item.id, name: item.name, reason: `Expires soon (${item.expiryDate})`, badge: 'NEAR EXPIRY', severity: 'warning' });
        }
      }
    }
    return alerts;
  },

  async updateInventoryAlertBell() {
    const inventory = await this.db.getAll('inventory');
    const alerts = this.computeInventoryAlerts(inventory);
    const badge = document.getElementById('alertCountBadge');
    badge.textContent = alerts.length;
    badge.classList.toggle('hidden', alerts.length === 0);
  },

  async renderInventory() {
    const q = (document.getElementById('inventorySearchInput').value || '').toLowerCase();
    const inventory = await this.db.getAll('inventory');
    const filtered = inventory.filter((i) =>
      i.name.toLowerCase().includes(q) || i.code.toLowerCase().includes(q) || (i.batch || '').toLowerCase().includes(q)
    );

    document.getElementById('inventoryTableBody').innerHTML = filtered.map((i) => {
      const isLow = Number(i.qty) <= Number(i.reorderLevel);
      const isExpired = i.expiryDate && new Date(i.expiryDate) <= new Date();
      return `
        <tr>
          <td><strong>${this.escape(i.code)}</strong></td>
          <td>${this.escape(i.name)}</td>
          <td>${this.escape(i.category)}</td>
          <td><strong>${i.qty} ${this.escape(i.unit)}</strong></td>
          <td>${i.reorderLevel} ${this.escape(i.unit)}</td>
          <td>${this.escape(i.batch)}<br><small class="muted-text">Exp: ${i.expiryDate || 'N/A'}</small></td>
          <td>
            ${isExpired ? '<span class="pill pill-danger">Expired</span>' : (isLow ? '<span class="pill pill-warning">Low Stock</span>' : '<span class="pill pill-success">Optimal</span>')}
          </td>
          <td><button class="btn btn-sm btn-outline" onclick="App.openStockModal('${i.id}')">Restock / Edit</button></td>
        </tr>
      `;
    }).join('');
  },

  async openStockModal(itemId = null) {
    const existing = itemId ? await this.db.get('inventory', itemId) : null;
    const item = existing || { code: '', name: '', category: 'Reagents', qty: 50, reorderLevel: 15, unit: 'Tests', batch: '', expiryDate: '' };

    this.openModal(`
      <div class="modal-header">
        <h3>${existing ? 'Update / Restock Item' : 'Add Inventory Item'}</h3>
        <button class="icon-btn" onclick="App.closeModal()">✕</button>
      </div>
      <form id="stockForm">
        <div class="grid-2">
          <div class="form-group"><label>Item Code *</label><input id="stCode" value="${this.escape(item.code)}" required /></div>
          <div class="form-group"><label>Category *</label><input id="stCat" value="${this.escape(item.category)}" required /></div>
        </div>
        <div class="form-group"><label>Reagent / Consumable Name *</label><input id="stName" value="${this.escape(item.name)}" required /></div>
        <div class="grid-2">
          <div class="form-group"><label>Current Quantity *</label><input type="number" id="stQty" min="0" value="${item.qty}" required /></div>
          <div class="form-group"><label>Reorder Threshold *</label><input type="number" id="stMin" min="0" value="${item.reorderLevel}" required /></div>
        </div>
        <div class="grid-2">
          <div class="form-group"><label>Unit (Tests / Pcs / mL) *</label><input id="stUnit" value="${this.escape(item.unit)}" required /></div>
          <div class="form-group"><label>Batch Number</label><input id="stBatch" value="${this.escape(item.batch)}" /></div>
        </div>
        <div class="form-group"><label>Expiry Date *</label><input type="date" id="stExp" value="${item.expiryDate}" required /></div>
        <button type="submit" class="btn btn-primary btn-block">Save Inventory Item</button>
      </form>
    `);

    document.getElementById('stockForm').onsubmit = async (e) => {
      e.preventDefault();
      const record = {
        id: existing ? existing.id : 'INV-' + Date.now().toString().slice(-5),
        code: document.getElementById('stCode').value.trim().toUpperCase(),
        name: document.getElementById('stName').value.trim(),
        category: document.getElementById('stCat').value.trim(),
        qty: Number(document.getElementById('stQty').value),
        reorderLevel: Number(document.getElementById('stMin').value),
        unit: document.getElementById('stUnit').value.trim(),
        batch: document.getElementById('stBatch').value.trim(),
        expiryDate: document.getElementById('stExp').value
      };
      await this.saveRecord('inventory', record);
      this.closeModal();
      this.toast('Inventory updated.');
      this.renderInventory();
    };
  },

  async renderExpenses() {
    const q = (document.getElementById('expenseSearchInput').value || '').toLowerCase();
    const expenses = await this.db.getAll('expenses');
    const filtered = expenses.filter((ex) =>
      ex.description.toLowerCase().includes(q) || ex.category.toLowerCase().includes(q)
    );

    document.getElementById('expensesTableBody').innerHTML = filtered.map((ex) => `
      <tr>
        <td><strong>${ex.id}</strong></td>
        <td>${ex.date}</td>
        <td><span class="pill pill-navy">${this.escape(ex.category)}</span></td>
        <td>${this.escape(ex.description)}</td>
        <td>${this.escape(ex.paymentMethod)}</td>
        <td><strong>${this.fmtMoney(ex.amount)}</strong></td>
        <td>${this.escape(ex.recordedBy)}</td>
      </tr>
    `).join('') || '<tr><td colspan="7" class="muted-text">No expenses recorded yet.</td></tr>';
  },

  openNewExpenseModal() {
    this.openModal(`
      <div class="modal-header">
        <h3>Record Business Expenditure</h3>
        <button class="icon-btn" onclick="App.closeModal()">✕</button>
      </div>
      <form id="expenseForm">
        <div class="grid-2">
          <div class="form-group"><label>Date *</label><input type="date" id="exDate" value="${new Date().toISOString().slice(0, 10)}" required /></div>
          <div class="form-group">
            <label>Category *</label>
            <select id="exCat">
              <option value="Reagents & Consumables">Reagents & Consumables</option>
              <option value="Staff Salaries & Allowances">Staff Salaries & Allowances</option>
              <option value="Utilities (Electricity / Water / Internet)">Utilities (Electricity / Water / Internet)</option>
              <option value="Equipment Calibration & Maintenance">Equipment Calibration & Maintenance</option>
              <option value="Rent & Facility">Rent & Facility</option>
              <option value="NextSMS & Software">NextSMS & Software</option>
            </select>
          </div>
        </div>
        <div class="form-group"><label>Description *</label><input id="exDesc" required placeholder="e.g. Purchase of 2 boxes EDTA tubes" /></div>
        <div class="grid-2">
          <div class="form-group"><label>Amount (TZS) *</label><input type="number" id="exAmt" min="1" required /></div>
          <div class="form-group">
            <label>Payment Method</label>
            <select id="exMethod"><option value="Cash">Cash</option><option value="Mobile Money">Mobile Money</option><option value="Bank">Bank</option></select>
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-block">Save Expense</button>
      </form>
    `);

    document.getElementById('expenseForm').onsubmit = async (e) => {
      e.preventDefault();
      const expense = {
        id: 'EXP-' + Date.now().toString().slice(-6),
        date: document.getElementById('exDate').value,
        category: document.getElementById('exCat').value,
        description: document.getElementById('exDesc').value.trim(),
        amount: Number(document.getElementById('exAmt').value),
        paymentMethod: document.getElementById('exMethod').value,
        recordedBy: this.session.name
      };
      await this.saveRecord('expenses', expense);
      await this.logAudit('EXPENSE_RECORDED', `Recorded ${this.fmtMoney(expense.amount)} for ${expense.category}`);
      this.closeModal();
      this.toast('Business expense saved.');
      this.renderExpenses();
    };
  },

  async renderFinance(period = 'daily') {
    const [orders, expenses] = await Promise.all([this.db.getAll('orders'), this.db.getAll('expenses')]);
    const now = new Date();
    let startStr = now.toISOString().slice(0, 10);
    let endStr = startStr;

    if (period === 'weekly') {
      const d = new Date(now);
      d.setDate(d.getDate() - 7);
      startStr = d.toISOString().slice(0, 10);
    } else if (period === 'monthly') {
      startStr = now.toISOString().slice(0, 7) + '-01';
    } else if (period === 'custom') {
      startStr = document.getElementById('financeStartDate').value || startStr;
      endStr = document.getElementById('financeEndDate').value || endStr;
    }

    const inRange = (dateStr) => {
      const d = (dateStr || '').slice(0, 10);
      return d >= startStr && d <= endStr;
    };

    const filteredOrders = orders.filter((o) => inRange(o.createdAt));
    const filteredExpenses = expenses.filter((e) => inRange(e.date));

    const grossBilled = filteredOrders.reduce((s, o) => s + Number(o.totalAmount || 0), 0);
    const cashCollected = filteredOrders.reduce((s, o) => s + Number(o.amountPaid || 0), 0);
    const receivables = Math.max(0, grossBilled - cashCollected);
    const totalExpenses = filteredExpenses.reduce((s, e) => s + Number(e.amount || 0), 0);
    const netProfit = cashCollected - totalExpenses;

    document.getElementById('financeKpis').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Collected Revenue</div><div class="kpi-value">${this.fmtMoney(cashCollected)}</div><div class="kpi-sub">Billed: ${this.fmtMoney(grossBilled)}</div></div>
      <div class="kpi-card warning"><div class="kpi-label">Unpaid Receivables</div><div class="kpi-value">${this.fmtMoney(receivables)}</div><div class="kpi-sub">${filteredOrders.length} Orders</div></div>
      <div class="kpi-card navy"><div class="kpi-label">Total Expenditure</div><div class="kpi-value">${this.fmtMoney(totalExpenses)}</div><div class="kpi-sub">${filteredExpenses.length} Vouchers</div></div>
      <div class="kpi-card ${netProfit < 0 ? 'danger' : ''}"><div class="kpi-label">Net Profit / (Loss)</div><div class="kpi-value">${this.fmtMoney(netProfit)}</div><div class="kpi-sub">${startStr} to ${endStr}</div></div>
    `;

    const byChannel = {};
    filteredOrders.forEach((o) => {
      if (o.amountPaid > 0) {
        byChannel[o.paymentMethod] = (byChannel[o.paymentMethod] || 0) + Number(o.amountPaid);
      }
    });
    document.getElementById('paymentBreakdownBox').innerHTML = Object.keys(byChannel).length
      ? Object.entries(byChannel).map(([k, v]) => `<div class="order-summary-bar" style="margin-top:0.5rem;"><span>${this.escape(k)}</span><strong>${this.fmtMoney(v)}</strong></div>`).join('')
      : '<p class="muted-text">No payments collected in this period.</p>';

    const byCat = {};
    filteredExpenses.forEach((e) => {
      byCat[e.category] = (byCat[e.category] || 0) + Number(e.amount);
    });
    document.getElementById('expenseBreakdownBox').innerHTML = Object.keys(byCat).length
      ? Object.entries(byCat).map(([k, v]) => `<div class="order-summary-bar" style="margin-top:0.5rem;"><span>${this.escape(k)}</span><strong>${this.fmtMoney(v)}</strong></div>`).join('')
      : '<p class="muted-text">No expenses recorded in this period.</p>';

    document.getElementById('pnlStatementTable').innerHTML = `
      <table class="data-table">
        <thead><tr><th>Profit & Loss Line Item (${startStr} — ${endStr})</th><th style="text-align:right;">Amount (TZS)</th></tr></thead>
        <tbody>
          <tr><td>Gross Diagnostic Services Billed</td><td style="text-align:right;">${this.fmtMoney(grossBilled)}</td></tr>
          <tr><td>Less: Outstanding Patient Receivables</td><td style="text-align:right;">(${this.fmtMoney(receivables)})</td></tr>
          <tr><td><strong>Net Cash & Digital Collections</strong></td><td style="text-align:right;"><strong>${this.fmtMoney(cashCollected)}</strong></td></tr>
          <tr><td>Less: Operating & Reagent Expenditure</td><td style="text-align:right;">(${this.fmtMoney(totalExpenses)})</td></tr>
          <tr style="background:#F1F5F9;"><td><strong>NET OPERATING PROFIT / (LOSS)</strong></td><td style="text-align:right;"><strong>${this.fmtMoney(netProfit)}</strong></td></tr>
        </tbody>
      </table>
    `;
  },

  async renderUsersAndLogs() {
    const [users, logs] = await Promise.all([this.db.getAll('users'), this.db.getAll('audit_logs')]);
    document.getElementById('usersTableBody').innerHTML = users.map((u) => `
      <tr>
        <td><strong>${this.escape(u.name)}</strong></td>
        <td>${this.escape(u.username)}</td>
        <td><span class="pill pill-navy">${u.role}</span></td>
        <td><span class="pill ${u.active !== false ? 'pill-success' : 'pill-danger'}">${u.active !== false ? 'Active' : 'Suspended'}</span></td>
        <td><button class="btn btn-sm btn-outline" onclick="App.toggleUserStatus('${u.id}')">${u.active !== false ? 'Suspend' : 'Activate'}</button></td>
      </tr>
    `).join('');

    const sortedLogs = [...logs].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).slice(0, 60);
    document.getElementById('auditLogsTableBody').innerHTML = sortedLogs.map((l) => `
      <tr>
        <td><small>${l.timestamp.slice(0, 19).replace('T', ' ')}</small></td>
        <td>${this.escape(l.user)}</td>
        <td><span class="pill pill-teal">${this.escape(l.action)}</span></td>
        <td>${this.escape(l.details)}</td>
      </tr>
    `).join('');
  },

  openNewUserModal() {
    this.openModal(`
      <div class="modal-header">
        <h3>Create Staff User Account</h3>
        <button class="icon-btn" onclick="App.closeModal()">✕</button>
      </div>
      <form id="newUserForm">
        <div class="form-group"><label>Full Name *</label><input id="uName" required /></div>
        <div class="form-group"><label>Username *</label><input id="uUser" required /></div>
        <div class="form-group">
          <label>Role *</label>
          <select id="uRole">
            <option value="Laboratory Technician">Laboratory Technician</option>
            <option value="Owner">Owner</option>
            <option value="Super Admin">Super Admin</option>
          </select>
        </div>
        <div class="form-group"><label>Initial Password / PIN *</label><input type="password" id="uPass" required /></div>
        <button type="submit" class="btn btn-primary btn-block">Create Account</button>
      </form>
    `);

    document.getElementById('newUserForm').onsubmit = async (e) => {
      e.preventDefault();
      const user = {
        id: 'USR-' + Date.now().toString().slice(-5),
        name: document.getElementById('uName').value.trim(),
        username: document.getElementById('uUser').value.trim(),
        role: document.getElementById('uRole').value,
        passwordHash: await this.hashText(document.getElementById('uPass').value),
        active: true
      };
      await this.saveRecord('users', user);
      await this.logAudit('USER_CREATED', `Created staff account ${user.username} (${user.role})`);
      this.closeModal();
      this.toast('Staff account created.');
      this.renderUsersAndLogs();
    };
  },

  async toggleUserStatus(userId) {
    const user = await this.db.get('users', userId);
    if (!user || user.id === this.session.id) return this.toast('Cannot suspend your own active session.', true);
    user.active = user.active === false;
    await this.saveRecord('users', user);
    await this.logAudit('USER_STATUS', `${user.active ? 'Activated' : 'Suspended'} ${user.username}`);
    this.renderUsersAndLogs();
  },

  async renderAdminPanel() {
    const [cloudCfg, labCfg, queue] = await Promise.all([
      this.db.get('settings', 'cloud_config'),
      this.db.get('settings', 'lab_profile'),
      this.db.getAll('sync_queue')
    ]);

    const pending = queue.filter((q) => q.status === 'PENDING').length;
    const synced = queue.filter((q) => q.status === 'SYNCED').length;

    document.getElementById('adminSystemKpis').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Database Mode</div><div class="kpi-value">${(cloudCfg?.mode || 'local').toUpperCase()}</div><div class="kpi-sub">Device: ${this.getDeviceId()}</div></div>
      <div class="kpi-card warning"><div class="kpi-label">Pending Sync Queue</div><div class="kpi-value">${pending}</div><div class="kpi-sub">Protected in IndexedDB</div></div>
      <div class="kpi-card navy"><div class="kpi-label">Synced Operations</div><div class="kpi-value">${synced}</div><div class="kpi-sub">Idempotent cloud writes</div></div>
    `;

    const lab = labCfg || DEFAULT_CONFIG;
    document.getElementById('cfgLabName').value = lab.labName;
    document.getElementById('cfgLabAddress').value = lab.labAddress;
    document.getElementById('cfgCurrency').value = lab.currency;
    document.getElementById('cfgWebAppUrl').value = cloudCfg?.webAppUrl || '';

    document.getElementById('adminConfigForm').onsubmit = async (e) => {
      e.preventDefault();
      const updatedLab = {
        key: 'lab_profile',
        labName: document.getElementById('cfgLabName').value.trim(),
        labTagline: lab.labTagline,
        labAddress: document.getElementById('cfgLabAddress').value.trim(),
        currency: document.getElementById('cfgCurrency').value.trim()
      };
      await this.db.put('settings', updatedLab);

      const newUrl = document.getElementById('cfgWebAppUrl').value.trim();
      if (newUrl) {
        await this.db.put('settings', {
          key: 'cloud_config',
          webAppUrl: newUrl,
          apiToken: cloudCfg?.apiToken || 'UPDATED-TOKEN',
          verified: true,
          mode: 'cloud',
          verifiedAt: new Date().toISOString()
        });
      }
      await this.logAudit('SYSTEM_CONFIG', 'Updated laboratory white-label / cloud endpoint settings');
      this.toast('System configuration saved.');
      this.checkFirstTimeConfiguration();
    };
  },

  bindGlobalEvents() {
    document.getElementById('setupForm').onsubmit = (e) => {
      e.preventDefault();
      this.verifyAndSaveWebAppUrl(
        document.getElementById('webAppUrlInput').value.trim(),
        document.getElementById('setupSecretInput').value.trim()
      );
    };

    document.getElementById('demoSeedBtn').onclick = async () => {
      this.showLoader('Preparing offline IndexedDB workspace...');
      await this.seedDefaultData();
      await this.checkFirstTimeConfiguration();
      this.hideLoader();
      this.toast('Offline preview ready! Sign in with admin / admin123, owner / owner123, or tech1 / tech123.');
    };

    document.getElementById('loginForm').onsubmit = (e) => {
      e.preventDefault();
      this.login(
        document.getElementById('loginRole').value,
        document.getElementById('loginUsername').value,
        document.getElementById('loginPassword').value
      );
    };

    document.getElementById('logoutBtn').onclick = () => {
      this.session = null;
      document.getElementById('appShell').classList.add('hidden');
      document.getElementById('authScreen').classList.remove('hidden');
    };

    document.getElementById('menuToggleBtn').onclick = () => document.getElementById('sidebar').classList.add('open');
    document.getElementById('closeSidebarBtn').onclick = () => document.getElementById('sidebar').classList.remove('open');
    document.getElementById('syncNowBtn').onclick = () => this.syncWithCloud(false);

    document.getElementById('installPwaBtn').onclick = async () => {
      if (!this.deferredPrompt) return;
      this.deferredPrompt.prompt();
      await this.deferredPrompt.userChoice;
      this.deferredPrompt = null;
      document.getElementById('installPwaBtn').classList.add('hidden');
    };

    document.getElementById('patientSearchInput').oninput = () => this.renderPatients();
    document.getElementById('openNewPatientModalBtn').onclick = () => this.openNewPatientModal();
    document.getElementById('specimenSearchInput').oninput = () => this.renderSpecimens();
    document.getElementById('specimenStatusFilter').onchange = () => this.renderSpecimens();
    document.getElementById('resultsSearchInput').oninput = () => this.renderResults();
    document.getElementById('resultsStatusFilter').onchange = () => this.renderResults();
    document.getElementById('catalogueSearchInput').oninput = () => this.renderCatalogue();
    document.getElementById('openNewTestModalBtn').onclick = () => this.openTestModal();
    document.getElementById('billingSearchInput').oninput = () => this.renderBilling();
    document.getElementById('paymentFilterSelect').onchange = () => this.renderBilling();
    document.getElementById('inventorySearchInput').oninput = () => this.renderInventory();
    document.getElementById('openNewStockModalBtn').onclick = () => this.openStockModal();
    document.getElementById('expenseSearchInput').oninput = () => this.renderExpenses();
    document.getElementById('openNewExpenseModalBtn').onclick = () => this.openNewExpenseModal();
    document.getElementById('openNewUserModalBtn').onclick = () => this.openNewUserModal();
    document.getElementById('alertBellBtn').onclick = () => this.navigate('inventory');

    document.querySelectorAll('.period-btn').forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll('.period-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const p = btn.dataset.period;
        document.getElementById('customDateRangeBar').classList.toggle('hidden', p !== 'custom');
        if (p !== 'custom') this.renderFinance(p);
      };
    });
    document.getElementById('applyCustomFinanceBtn').onclick = () => this.renderFinance('custom');

    document.getElementById('forceFullSyncBtn').onclick = () => this.syncWithCloud(false);
    document.getElementById('exportBackupBtn').onclick = async () => {
      const backup = {};
      for (const s of this.db.stores) backup[s] = await this.db.getAll(s);
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `Mkombozi_LIMS_Backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
    };
    document.getElementById('clearSyncedQueueBtn').onclick = async () => {
      const queue = await this.db.getAll('sync_queue');
      for (const item of queue) {
        if (item.status === 'SYNCED') await this.db.delete('sync_queue', item.id);
      }
      this.toast('Purged already-synced queue logs.');
      this.renderAdminPanel();
    };
    document.getElementById('testCloudPingBtn').onclick = () => this.syncWithCloud(false);

    window.addEventListener('online', () => this.updateNetworkStatus());
    window.addEventListener('offline', () => this.updateNetworkStatus());
  },

  updateNetworkStatus() {
    const online = navigator.onLine;
    ['networkIndicator', 'authConnectionStatus'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = online ? '● Online' : '● Offline Mode';
      el.className = `status-pill ${online ? 'online' : 'offline'}`;
    });
    if (online && this.session) this.syncWithCloud(true);
  },

  getDeviceId() {
    let id = localStorage.getItem('mmlms_device_id');
    if (!id) {
      id = 'DEV-' + Math.random().toString(36).slice(2, 10).toUpperCase();
      localStorage.setItem('mmlms_device_id', id);
    }
    return id;
  },

  async hashText(text) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  },

  fmtMoney(val) {
    return Number(val || 0).toLocaleString() + ' TZS';
  },

  escape(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  },

  openModal(html) {
    document.getElementById('modalContent').innerHTML = html;
    document.getElementById('modalBackdrop').classList.remove('hidden');
  },

  closeModal() {
    document.getElementById('modalBackdrop').classList.add('hidden');
  },

  showLoader(msg) {
    document.getElementById('loaderMessage').textContent = msg;
    document.getElementById('globalLoader').classList.remove('hidden');
  },

  hideLoader() {
    document.getElementById('globalLoader').classList.add('hidden');
  },

  toast(msg, isError = false) {
    const div = document.createElement('div');
    div.className = `toast ${isError ? 'error' : ''}`;
    div.textContent = msg;
    document.getElementById('toastContainer').appendChild(div);
    setTimeout(() => div.remove(), 4200);
  }
};

window.addEventListener('DOMContentLoaded', () => App.init());