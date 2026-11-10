// Open the same disclosures a user opens before selecting a place or repeat rule.
async function clickPlace(page, selector) {
  if(!await page.locator(selector).isVisible())await page.locator('#course-place-selector summary').click();
  await page.locator(selector).click();
}
async function showRecurrence(page) {
  if(await page.locator('#recurrence-details').getAttribute('open')===null)await page.locator('#recurrence-details summary').click();
}
async function selectQueryBuilding(page,name){
  const choice=page.locator(`[data-choose="${name}"]`);
  if(!await choice.isVisible())await page.locator('#building-selector summary').click();
  await choice.click();
}
async function openQueryFilters(page){
  if(await page.locator('#filter-disclosure').getAttribute('open')===null)await page.locator('#filter-disclosure summary').click();
}
module.exports={clickPlace,showRecurrence,selectQueryBuilding,openQueryFilters};
