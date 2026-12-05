import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { useStore } from "../lib/store";
import { DiscoverySheet } from "./DiscoverySheet";
const source = {id:"s",name:"Production",provider:"aws" as const,location:"eu-west-1",username:"deploy",profile:"lab",privateIp:false,periodic:false};
beforeEach(()=>{const el=document.createElement("div");el.id="overlay";document.body.append(el);});
afterEach(()=>{document.getElementById("overlay")?.remove();vi.restoreAllMocks();});
it("reviews a source, excludes duplicates and does not remove missing hosts by default",async()=>{
 vi.spyOn(api,"discoverySources").mockResolvedValue([source]);const candidate={key:"i-1",name:"web",address:"192.0.2.7",username:"deploy",port:22,group:"eu-west-1",tags:[]};
 vi.spyOn(api,"sourcePreview").mockResolvedValue({nonce:"n",preview:{rows:[{host:candidate,status:"new"},{host:{...candidate,key:"i-2",name:"duplicate"},status:"duplicate"}],vanished:[["h","gone"]]}});
 const apply=vi.spyOn(api,"sourceApply").mockResolvedValue(undefined);vi.spyOn(api,"vault").mockResolvedValue(useStore.getState().vault);
 render(<DiscoverySheet close={vi.fn()}/>);await screen.findByRole("option",{name:"Production"});fireEvent.change(screen.getByLabelText("Source"),{target:{value:"s"}});fireEvent.click(screen.getByRole("button",{name:"Preview changes"}));
 expect(await screen.findByRole("checkbox",{name:/duplicate ·/})).toBeDisabled();expect(screen.getByRole("checkbox",{name:/Remove missing host/})).not.toBeChecked();await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"Import"}));});expect(apply).toHaveBeenCalledWith("s","n",["i-1"],[]);
});

it("saves the chosen AWS profile and regions before previewing",async()=>{
 const list=vi.spyOn(api,"discoverySources").mockResolvedValueOnce([]).mockResolvedValue([source]);
 const save=vi.spyOn(api,"sourceSave").mockResolvedValue();vi.spyOn(api,"awsProfiles").mockResolvedValue(["production"]);vi.spyOn(api,"sourcePreview").mockRejectedValue({code:"discoveryUnavailable",message:"failed",args:{}});
 render(<DiscoverySheet close={vi.fn()}/>);await act(async()=>{});
 await act(async()=>{fireEvent.change(screen.getByLabelText("Provider"),{target:{value:"aws"}});});
 fireEvent.change(screen.getByLabelText("Name"),{target:{value:"New account"}});fireEvent.change(screen.getByLabelText("AWS profile"),{target:{value:"production"}});fireEvent.change(screen.getByLabelText("Regions (comma-separated)"),{target:{value:"eu-west-1,us-east-1"}});fireEvent.change(screen.getByLabelText("User"),{target:{value:"ubuntu"}});
 fireEvent.click(screen.getByLabelText("Use private IP addresses"));fireEvent.click(screen.getByLabelText(/Check every 15 minutes/));
 await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"Preview changes"}));});expect(save).toHaveBeenCalledWith(expect.objectContaining({name:"New account",username:"ubuntu",profile:"production",privateIp:true,periodic:true}));expect(list).toHaveBeenCalledTimes(2);
});
