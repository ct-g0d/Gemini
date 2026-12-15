const CERT_MESSAGE_BY_ERROR = new Map([
  ['ERR_CERT_AUTHORITY_INVALID', '此网站的证书颁发机构不受信任'],
  ['ERR_CERT_COMMON_NAME_INVALID', '证书上的地址与网站地址不匹配'],
  ['ERR_CERT_DATE_INVALID', '证书已过期或尚未生效'],
  ['ERR_CERT_REVOKED', '证书已被吊销'],
  ['ERR_CERT_WEAK_SIGNATURE_ALGORITHM', '证书签名算法不安全'],
  ['ERR_SSL_PINNED_KEY_NOT_IN_CERT_CHAIN', '证书未通过固定公钥校验'],
]);

const describeCertError = (error) => (typeof error === 'string' && error ? CERT_MESSAGE_BY_ERROR.get(error) || error : '证书校验失败');

class CertificateManager {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.pending = new Map();
    this.nextId = 1;
  }

  pendingCount() { return this.pending.size; }

  handleError({ event = null, webContents = null, url = '', error = '', callback = null, owner = null } = {}) {
    try { event?.preventDefault?.(); } catch {}
    if (typeof callback !== 'function') return null;
    if (!owner || owner.closed) { try { callback(false); } catch {} return null; }
    const id = `cert-${this.nextId++}`;
    const record = { id, callback, webContents, url: String(url || ''), at: this.now() };
    this.pending.set(id, record);
    try { webContents?.once?.('destroyed', () => this.deny(id)); } catch {}
    let shown = null;
    try {
      shown = owner.overlay?.show?.({
        surfaceType: 'sheet',
        invokingWebContents: webContents,
        payload: {
          label: '证书',
          title: '此网站的证书有问题',
          message: `${describeCertError(error)}：${record.url}。继续前往可能泄露账号与浏览数据。`,
          panelWidth: 460,
          panelHeight: 260,
          options: [
            { label: '返回安全页面', action: 'cert-deny', payload: { id }, icon: 'back' },
            { label: '继续前往（不安全）', action: 'cert-allow', payload: { id }, icon: 'shield' },
          ],
        },
      });
    } catch { shown = null; }
    if (shown) return id;
    this.deny(id);
    return null;
  }

  decide(id, allow) {
    const record = typeof id === 'string' ? this.pending.get(id) : null;
    if (!record) return false;
    this.pending.delete(id);
    try { record.callback(allow === true); } catch {}
    return true;
  }

  allow(id) { return this.decide(id, true); }
  deny(id) { return this.decide(id, false); }
}

module.exports = { CERT_MESSAGE_BY_ERROR, CertificateManager, describeCertError };
