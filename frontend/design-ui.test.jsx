import {render, screen, cleanup} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {afterEach, test, expect, vi} from "vitest";
import {useState} from "react";
import {Select} from "./src/UI";
afterEach(cleanup);
test("styled select keeps required validation, native label and FormData", async()=>{
 const user=userEvent.setup(), changed=vi.fn();
 render(<form data-testid="form"><label>Category<Select name="category" required defaultValue="" onChange={changed}><option value="">Choose</option><option value="pharmacy">Pharmacy</option></Select></label></form>);
 const sel=screen.getByRole("combobox",{name:"Category"});
 expect(sel.tagName).toBe("SELECT");
 expect(sel.classList.contains("dosely-select")).toBe(true);
 expect(sel.checkValidity()).toBe(false);
 await user.selectOptions(sel,"pharmacy");
 expect(sel.checkValidity()).toBe(true);
 expect(new FormData(screen.getByTestId("form")).get("category")).toBe("pharmacy");
 expect(changed).toHaveBeenCalledOnce();
});
test("controlled select retains React event values and disabled state", async()=>{
 const user=userEvent.setup();
 function Example(){const [payment,setPayment]=useState("Cash");return <><label>Payment method<Select value={payment} onChange={event=>setPayment(event.target.value)}><option>Cash</option><option>Card</option></Select></label><p>{payment}</p><Select aria-label="Unavailable" disabled><option>No options</option></Select></>;}
 render(<Example/>);
 await user.selectOptions(screen.getByLabelText("Payment method"),"Card");
 expect(screen.getByLabelText("Payment method").value).toBe("Card");
 expect(screen.getByText("Card",{selector:"p"})).toBeTruthy();
 expect(screen.getByLabelText("Unavailable").disabled).toBe(true);
});
