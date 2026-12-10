const assert = require('node:assert/strict');
const { AppController } = require('../src/main/app-controller.js');

function closeGuard(mode) {
  let active = [{}];
  let finalized = 0;
  const privateMode = mode === 'private';
  const controller = {
    id: `${mode}-window`,
    mode,
    privateMode,
    closed: false,
    normalClosePending: false,
    privateClosePending: false,
    downloads: privateMode
      ? { getActivePrivateRecords: () => active }
      : { getActiveRecords: () => active },
    finalizeClose() {
      finalized += 1;
      return true;
    },
    overlay: { show() {} },
  };
  const app = Object.create(AppController.prototype);
  app.quitting = false;
  app.windows = new Map([[controller.id, controller]]);

  assert.equal(app[`request${privateMode ? 'Private' : 'Normal'}WindowClose`](controller), false);
  assert.equal(finalized, 0, `${mode} close is vetoed while a download is active`);

  active = [];
  assert.equal(app[`request${privateMode ? 'Private' : 'Normal'}WindowClose`](controller), true);
  assert.equal(finalized, 1, `${mode} close retries after the download finishes`);
  assert.equal(controller[privateMode ? 'privateClosePending' : 'normalClosePending'], false);
}

closeGuard('normal');
closeGuard('private');
console.log('PASS: stale download close vetoes clear when downloads finish.');
