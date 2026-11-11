// Open the same disclosures a user opens before selecting a place or repeat rule.
async function clickPlace(page, selector) {
  if(!await page.locator(selector).isVisible())await page.locator('#course-place-selector summary').click();
  await page.locator(selector).click();
}
async function showRecurrence(page) {
  if(await page.locator('#recurrence-details').getAttribute('open')===null)await page.locator('#recurrence-details summary').click();
}
async function selectQueryBuilding(page,name){
  await openQueryLocation(page);
  await page.locator(`[data-choose="${name}"]`).click();
  await page.locator('#building-selector summary').click();
}
async function openQueryLocation(page){
  if(await page.locator('#building-selector').getAttribute('open')===null)await page.locator('#building-selector summary').click();
}
async function selectQueryFloor(page,floor){
  await openQueryLocation(page);
  await page.locator(`[data-floor="${floor}"]`).click();
}
async function openQueryFilters(page){
  if(await page.locator('#filter-disclosure').getAttribute('open')===null)await page.locator('#filter-disclosure summary').click();
}
module.exports={clickPlace,showRecurrence,selectQueryBuilding,openQueryLocation,selectQueryFloor,openQueryFilters};
