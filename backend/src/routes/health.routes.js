const { Router } = require('express');
const mongoose = require('mongoose');
const { isReady } = require('../utils/startupReadiness');

const router = Router();

router.get('/', (req, res) => {
  const dbStates = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  const ready = isReady();
  res.status(ready ? 200 : 503).json({
    success: ready,
    message: ready ? 'Feniq API is ready.' : 'Feniq API is not ready.',
    db: dbStates[mongoose.connection.readyState] || 'unknown',
    // The commit this server runs (Render sets RENDER_GIT_COMMIT) - so a
    // production operation that needs new code (e.g. a re-import) can check
    // the deploy really landed first. Null off Render.
    commit: process.env.RENDER_GIT_COMMIT ? String(process.env.RENDER_GIT_COMMIT).slice(0, 12) : null,
    time: new Date().toISOString(),
  });
});

module.exports = router;
