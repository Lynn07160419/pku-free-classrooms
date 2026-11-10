// Feature checks start after onboarding. The guide has its own first-visit check.
async function markReturning(visitor) {
  await visitor.addInitScript(() => {
    if (location.origin !== 'null') localStorage.setItem('xushi-guide:done', 'seen');
  });
  return visitor;
}

module.exports = {
  returningPage: async (browser, options) => markReturning(await browser.newPage(options)),
  returningContext: async (browser, options) => markReturning(await browser.newContext(options)),
};
