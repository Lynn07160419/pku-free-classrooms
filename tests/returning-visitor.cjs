// Feature checks start after onboarding. The guide has its own first-visit check.
async function markReturning(visitor) {
  await visitor.addInitScript(() => {
    if (location.origin !== 'null') {
      localStorage.setItem('xushi-guide:done', 'seen');
      localStorage.setItem('quna:release:2026-11-17-capacity-mobile', 'seen');
      // These existing feature suites exercise the full graphical timetables.
      // First-visit/default list and agenda behavior is tested separately.
      for(const device of ['mobile','desktop']){
        localStorage.setItem('xushi:view:classrooms:'+device,'timeline');
        localStorage.setItem('xushi:view:timetable:'+device,'week');
      }
    }
  });
  return visitor;
}

module.exports = {
  returningPage: async (browser, options) => markReturning(await browser.newPage(options)),
  returningContext: async (browser, options) => markReturning(await browser.newContext(options)),
};
