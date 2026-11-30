// What the main tool can use:  const hg = require('heygen-tool');
module.exports = {
  ...require('./login.js'),          // status(account), login(account, opts)
  closeWindow: account => require('./chrome.js').quit(account),
  chrome: require('./chrome.js'),
};
