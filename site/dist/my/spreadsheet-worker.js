importScripts('../vendor/sheetjs/xlsx.full.min.js');

self.onmessage=async({data:{file}})=>{
  try{
    const {parseSheet,decodeCSV}=await import('./spreadsheet-parser.mjs');
    if(file.size>8*1024*1024)throw Error('文件请控制在 8 MB 以内');
    const extension=file.name.split('.').at(-1).toLowerCase(),bytes=await file.arrayBuffer();
    if(!['xlsx','xls','csv'].includes(extension))throw Error('请选择 .xlsx、.xls 或 .csv 文件');
    const csv=extension==='csv',options={type:csv?'string':'array',raw:true,cellHTML:false,cellFormula:true,cellNF:true,sheetRows:501};
    let book;
    try{book=globalThis.XLSX.read(csv?decodeCSV(bytes):bytes,options);}
    catch{throw Error('无法读取表格，请确认文件未损坏、未加密，或在 Excel 中另存为 .xlsx / CSV 后重试');}
    if(book.SheetNames.length>20)throw Error('文件超过 20 个工作表，请仅保留需要导入的课表');
    const sheets=book.SheetNames.map(name=>{
      const sheet=book.Sheets[name];
      try{
        if(!sheet['!ref'])throw Error('这个工作表是空的');
        const range=globalThis.XLSX.utils.decode_range(sheet['!fullref']||sheet['!ref']);
        if(range.e.r>=500||range.e.c>=60)throw Error('这个工作表超过 500 行或 60 列，请缩小范围后重试');
        const matrix=globalThis.XLSX.utils.sheet_to_json(sheet,{header:1,raw:true,defval:'',range:0}),warnings=[];
        // Preserve room identifiers displayed with leading zeroes, without converting numeric time fractions to locale-dependent text.
        for(const [address,cell] of Object.entries(sheet))if(/^[A-Z]+\d+$/.test(address)&&cell.t==='n'&&/^0{2,}$/.test(cell.z||'')){
          const {r,c}=globalThis.XLSX.utils.decode_cell(address);if(matrix[r])matrix[r][c]=globalThis.XLSX.utils.format_cell(cell);
        }
        if(Object.values(sheet).some(cell=>cell?.f))warnings.push('公式只读取文件中保存的结果，请先在 Excel 中计算并保存后再导入。');
        return {name,...parseSheet(matrix,{name,merges:sheet['!merges']||[]}),warnings};
      }catch(error){return {name,courses:[],error:error.message};}
    });
    self.postMessage({result:{sheets}});
  }catch(error){self.postMessage({error:error.message||'读取表格失败，请重新选择文件'});}
};
