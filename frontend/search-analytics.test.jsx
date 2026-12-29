import React,{useState} from "react";
import {test,expect,afterEach} from "vitest";
import {render,screen,cleanup,within} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {rankSearch,SearchPicker,productOption} from "./src/SearchPicker";
import {RevenueTrend,PaymentChart,DetailedCharts,FinancialBreakdown,PeriodPresets} from "./src/AnalyticsCharts";
afterEach(cleanup);
const options=[{value:"1",label:"Paracetamol · 500mg",code:"DS-10",terms:["Pharmacy","500mg"]},{value:"2",label:"Paracetamol · 250mg",code:"DS-20"},{value:"3",label:"Ibuprofen · 200mg",code:"DS-30"}];
test("ranked name, typo, exact SKU and literal strength",()=>{
 expect(rankSearch(options,"parac").map(o=>o.value).sort()).toEqual(["1","2"]);
 expect(rankSearch(options,"paracetmol").length).toBe(2);
 expect(rankSearch(options,"ds10")[0].value).toBe("1");
 expect(rankSearch(options,"paracetamol 500 mg").map(o=>o.value)).toEqual(["1"]);
 expect(rankSearch(options,"paracetamol 550mg")).toEqual([]);
});
test("type and keyboard select explicitly; clearing does not pick a medicine",async()=>{
 const u=userEvent.setup();
 function Harness(){const [id,setId]=useState("");return <><SearchPicker label="Medicine" required options={options} value={id} onChange={setId}/><output>{id||"none"}</output></>;}
 render(<Harness/>);const input=screen.getByRole("combobox",{name:"Medicine"});
 await u.type(input,"parac");expect(screen.getAllByRole("option")).toHaveLength(2);
 await u.keyboard("{Enter}");expect(screen.getByText("none")).toBeTruthy();
 await u.keyboard("{ArrowDown}{Enter}");expect(input.value).toMatch(/Paracetamol/);
 expect(screen.queryByRole("listbox")).toBeNull();
 await u.click(screen.getByRole("button",{name:"Clear Medicine"}));expect(screen.getByText("none")).toBeTruthy();
 await u.type(input,"ibupro");await u.click(screen.getByRole("option",{name:/Ibuprofen/}));expect(input.value).toBe("Ibuprofen · 200mg");
});
const data={from:"2026-12-01",to:"2026-12-02",currency:"GHS",daily:[{day:"2026-12-01",revenue:5000,transactions:2},{day:"2026-12-02",revenue:-2000,refunds:2000,transactions:0}],expenseDaily:[{day:"2026-12-01",expenses:1000}],methods:[{payment:"Cash",transactions:2,total:3000},{payment:"Card",transactions:0,total:-500}],revenue:3000,cost:null,gross_profit:null,net_profit:null,expenses:1000,operating_expenses:600,supplier_spending:400};
test("trend toggles and shows negative net sales and payment refund values",async()=>{
 const u=userEvent.setup();render(<><RevenueTrend data={data}/><PaymentChart data={data}/><FinancialBreakdown data={data}/></>);
 await u.click(screen.getByRole("button",{name:"Net sales"}));expect(screen.getAllByText("GHS -20.00").length).toBeGreaterThan(0);
 await u.click(screen.getByRole("button",{name:/Card.*GHS -5.00/}));expect(screen.getByText(/Card: 0% of transactions/)).toBeTruthy();
 expect(screen.getAllByText("Not available").length).toBe(3);
 await u.click(screen.getByRole("button",{name:"Spending"}));expect(screen.getByText("Supplier spending")).toBeTruthy();
});
test("detailed analytic charts filter currency and provide measure choices",async()=>{
 const u=userEvent.setup();render(<DetailedCharts range={{from:data.from,to:data.to}} currency="GHS" load={{data:{from:data.from,to:data.to,products:[{id:"1",name:"Paracetamol",sku:"ABC",currency:"GHS",gross:1000,units:3,refunded_units:1},{id:"2",name:"Foreign product",currency:"USD",gross:10000,units:100}],hourly:[{hour:"10",currency:"GHS",sales:3,gross:1000}],employee:[]}}}/>);
 expect(screen.queryByText("Foreign product")).toBeNull();await u.click(screen.getByRole("button",{name:"Units"}));await u.click(screen.getByRole("button",{name:/Paracetamol/}));expect(screen.getByText(/3 sold · 1 refunded/)).toBeTruthy();expect(screen.getByRole("img",{name:"Selling hours"})).toBeTruthy();
});
