// Real libraries through the renderer. Not part of the default suite: their packages are not dependencies
// of this repository. `bun install` in this folder brings them (the scheduled react-release job does it),
// and ../libraries.test.ts skips itself until then. This folder is outside the typescript gate for the
// same reason (packages/borgo/tsconfig.json).
import * as React from "react";
import { useState } from "react";
import { Toaster } from "sonner";
import * as Dialog from "@radix-ui/react-dialog";
import * as Switch from "@radix-ui/react-switch";
import * as Tabs from "@radix-ui/react-tabs";
import { Button as AriaButton, TextField, Label, Input as AriaInput, Checkbox, Select as AriaSelect, SelectValue, Popover, ListBox, ListBoxItem, Tabs as AriaTabs, TabList, Tab, TabPanel } from "react-aria-components";
import useSWR, { SWRConfig } from "swr";
import { useForm } from "react-hook-form";
import { create } from "zustand";
import { atom, useAtom, Provider as JotaiProvider } from "jotai";
export type Case = { name: string; el: () => React.ReactNode };
const delay = <T,>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms));
const C = (name: string, el: () => React.ReactNode): Case => ({ name, el });
const useStore = create<{ n: number }>(() => ({ n: 4 }));
const countAtom = atom(11);
function Jo() { const [n] = useAtom(countAtom); return <i>{n}</i>; }
function Zu() { const n = useStore((s) => s.n); return <i>{n}</i>; }
function Swr() { const { data } = useSWR("k", () => delay(1, "x"), { fallbackData: "fb" }); return <i>{data}</i>; }
function Rhf() { const { register, formState } = useForm({ defaultValues: { name: "Ada", ok: true } }); return <form><input {...register("name", { required: true })} /><input type="checkbox" {...register("ok")} /><b>{String(formState.isDirty)}</b></form>; }
export const cases: Case[] = [
  C("lib-sonner", () => <div><Toaster /></div>),
  C("lib-radix", () => <div><Dialog.Root><Dialog.Trigger>open</Dialog.Trigger><Dialog.Portal><Dialog.Overlay /><Dialog.Content><Dialog.Title>T</Dialog.Title><Dialog.Description>D</Dialog.Description><Dialog.Close>x</Dialog.Close></Dialog.Content></Dialog.Portal></Dialog.Root><Switch.Root defaultChecked name="s"><Switch.Thumb /></Switch.Root><Tabs.Root defaultValue="a"><Tabs.List><Tabs.Trigger value="a">A</Tabs.Trigger><Tabs.Trigger value="b">B</Tabs.Trigger></Tabs.List><Tabs.Content value="a">pa</Tabs.Content><Tabs.Content value="b">pb</Tabs.Content></Tabs.Root></div>),
  C("lib-react-aria", () => <div><AriaButton>press</AriaButton><TextField defaultValue="v"><Label>Name</Label><AriaInput /></TextField><Checkbox defaultSelected>chk</Checkbox><AriaSelect><Label>Pick</Label><AriaButton><SelectValue /></AriaButton><Popover><ListBox><ListBoxItem id="a">A</ListBoxItem><ListBoxItem id="b">B</ListBoxItem></ListBox></Popover></AriaSelect><AriaTabs><TabList aria-label="t"><Tab id="1">One</Tab><Tab id="2">Two</Tab></TabList><TabPanel id="1">p1</TabPanel><TabPanel id="2">p2</TabPanel></AriaTabs></div>),
  C("lib-swr", () => <SWRConfig value={{ provider: () => new Map() }}><Swr /></SWRConfig>),
  C("lib-react-hook-form", () => <Rhf />),
  C("lib-zustand-jotai", () => <JotaiProvider><Zu /><Jo /></JotaiProvider>),
];
