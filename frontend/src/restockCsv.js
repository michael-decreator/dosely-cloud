export const columns=["line_reference","product_name","category","variant","sku","quantity","unit_cost","expiry_date","supplier","shelf_location"];
const required=["line_reference","product_name","category","quantity","unit_cost","expiry_date"];
// RFC-style CSV, including Excel's UTF-8 BOM and escaped double quotes.
export function parseRestockCsv(source){
 const rows=[];let row=[],cell="",quoted=false,closed=false;
 const endCell=()=>{row.push(cell);cell="";closed=false;};
 const endRow=()=>{endCell();if(row.some(x=>x.trim()))rows.push(row);row=[];};
 const text=source.replace(/^\uFEFF/,"");
 for(let n=0;n<text.length;n++){
  const c=text[n];
  if(quoted){
   if(c==='"'){if(text[n+1]==='"'){cell+='"';n++;}else {quoted=false;closed=true;}}
   else cell+=c;
  }else if(c===",")endCell();
  else if(c==="\n"||c==="\r"){if(c==="\r"&&text[n+1]==="\n")n++;endRow();}
  else if(c==='"'&&!cell&&!closed)quoted=true;
  else if(c==='"'||closed)throw new Error("Invalid CSV quoting. Save as CSV UTF-8 (comma-delimited) in Excel.");
  else cell+=c;
 }
 if(quoted)throw new Error("Unclosed quote in CSV. Check the sheet and save it again.");
 if(cell||row.length||closed)endRow();
 const header=rows.shift()?.map(s=>s.trim().toLowerCase())||[];
 if(!required.every(c=>header.includes(c))||new Set(header).size!==header.length||header.some(c=>!columns.includes(c)))throw new Error("CSV headers do not match the template. Download the template and keep its column names.");
 if(!rows.length||rows.length>100)throw new Error("Include 1–100 medicine rows. For a larger delivery, use separate unique reference suffixes for each part.");
 return rows.map((r,n)=>{
  if(r.length!==header.length)throw new Error("CSV row "+(n+2)+" has the wrong number of columns. Check commas and quotes.");
  return Object.fromEntries(columns.map(c=>[c, r[header.indexOf(c)]?.trim()||""]));
 });
}
export function csvText(rows,headers=columns){
 const esc=v=>{let s=String(v??"");if(/^\s*[=+@-]|^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
 return "\uFEFF"+headers.join(",")+"\r\n"+rows.map(r=>headers.map(c=>esc(r[c])).join(",")).join("\r\n")+"\r\n";
}
export function downloadCsv(name,content){
 const url=URL.createObjectURL(new Blob([content],{type:"text/csv;charset=utf-8"}));
 const a=document.createElement("a");a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
