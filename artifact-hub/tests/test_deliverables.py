"""Deliverables (0.4.0): grouping on publish, scratch exclusion, move / split / merge, legacy stores, API back-compat."""
import json
import shutil
import time
from pathlib import Path

from test_artifact_hub import API, HTML, Base, plug, paths, storemod, Refused
from artifact_hub_core import deliverables as dl


def page(title):
    return f"<!doctype html><html><head><title>{title}</title></head><body><h1>{title}</h1></body></html>"


class DBase(Base):
    def pub(self, name, title=None, sub=None, session: "str | None" = "s1", **kw):
        p = self.write(name, page(title or name), sub=sub)
        origin = {"session_id": session, "platform": None, "tool": "t"} if session else {"session_id": None, "platform": "cron", "tool": "t"}
        meta, created = self.s.publish(str(p), origin=origin, **kw)
        return p, meta

    def d_of(self, meta):
        return self.s.deliverable_of(meta["id"])

    def age(self, did, seconds):
        """Make a stored deliverable look older (its created_at drives the 24 h window)."""
        f = self.s._dpath(did)
        r = json.loads(f.read_text())
        r["created_at"] = time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(time.time() - seconds))
        f.write_text(json.dumps(r))


class TestGrouping(DBase):
    def test_same_session_and_folder_join(self):
        _, a = self.pub("one.html", "Alpha", sub="proj")
        _, b = self.pub("two.html", "Beta", sub="proj")
        self.assertEqual(self.d_of(a)["id"], self.d_of(b)["id"])
        self.assertEqual(self.d_of(a)["pages"], [a["id"], b["id"]])
        self.assertEqual(len(self.s.list_deliverables()), 1)

    def test_other_folder_or_session_does_not_join(self):
        _, a = self.pub("one.html", sub="p1")
        _, b = self.pub("two.html", sub="p2")
        _, c = self.pub("three.html", sub="p1", session="s2")
        self.assertEqual(len({self.d_of(x)["id"] for x in (a, b, c)}), 3)

    def test_no_session_never_groups_implicitly(self):
        _, a = self.pub("one.html", sub="p", session=None)
        _, b = self.pub("two.html", sub="p", session=None)
        self.assertNotEqual(self.d_of(a)["id"], self.d_of(b)["id"])

    def test_24h_window(self):
        _, a = self.pub("one.html", sub="p")
        self.age(self.d_of(a)["id"], 25 * 3600)
        _, b = self.pub("two.html", sub="p")
        self.assertNotEqual(self.d_of(a)["id"], self.d_of(b)["id"])
        # a fresh deliverable from the same session is picked next, the newest one
        _, c = self.pub("three.html", sub="p")
        self.assertEqual(self.d_of(b)["id"], self.d_of(c)["id"])

    def test_archived_deliverable_is_not_a_target(self):
        _, a = self.pub("one.html", sub="p")
        self.s.patch_deliverable(self.d_of(a)["id"], {"archived": True})
        _, b = self.pub("two.html", sub="p")
        self.assertNotEqual(self.d_of(a)["id"], self.d_of(b)["id"])

    def test_group_key_rule(self):
        root = Path("/x/projects")
        self.assertEqual(dl.group_key("/x/projects/gt/board/walk/01.html", root), "gt/board/walk")
        self.assertEqual(dl.group_key("/x/projects/gt/board/walk/deep/er/01.html", root), "gt/board/walk")
        self.assertEqual(dl.group_key("/x/projects/desk-design/routes/a.html", root), "desk-design/routes")
        self.assertNotEqual(dl.group_key("/x/projects/desk-design/deck/a.html", root), dl.group_key("/x/projects/desk-design/routes/a.html", root))
        self.assertEqual(dl.group_key("/x/projects/solo/index.html", root), "solo")
        self.assertEqual(dl.group_key("/elsewhere/a/b.html", root), "/elsewhere/a")

    def test_explicit_title_reuses_within_session(self):
        _, a = self.pub("one.html", "A", sub="p1", deliverable="My study")
        _, b = self.pub("two.html", "B", sub="p2", deliverable="my study")  # other folder, same title, same session
        _, c = self.pub("three.html", "C", sub="p1", session="s2", deliverable="My study")  # other session: its own
        self.assertEqual(self.d_of(a)["id"], self.d_of(b)["id"])
        self.assertNotEqual(self.d_of(a)["id"], self.d_of(c)["id"])
        self.assertEqual(self.s.get_deliverable(self.d_of(a)["id"])["title"], "My study")
        self.assertFalse(self.s.get_deliverable(self.d_of(a)["id"])["title_auto"])

    def test_explicit_id_joins_any_session(self):
        _, a = self.pub("one.html", "A", sub="p1")
        did = self.d_of(a)["id"]
        _, b = self.pub("two.html", "B", sub="elsewhere", session="s9", deliverable=did)
        self.assertEqual(self.d_of(b)["id"], did)

    def test_cover_rules_and_title(self):
        _, a = self.pub("route-a.html", "Route A", sub="p")
        d = self.s.get_deliverable(self.d_of(a)["id"])
        self.assertEqual(d["cover_id"], a["id"])  # first page when nothing better
        self.assertEqual(d["title"], "Route A")
        _, deck = self.pub("study-deck.html", "The study", sub="p")
        d = self.s.get_deliverable(self.d_of(a)["id"])
        self.assertEqual(d["cover_id"], deck["id"])  # filename says deck
        self.assertEqual(d["title"], "The study")  # the cover page's <title>, not a filename
        self.assertEqual([x["id"] for x in d["pages"]][0], deck["id"])  # cover first in the switcher
        _, main = self.pub("main.html", "Main page", sub="p")
        self.assertEqual(self.s.get_deliverable(d["id"])["cover_id"], deck["id"])  # a second keyword page does not displace it
        _, picked = self.pub("zzz.html", "Picked", sub="p", cover=True)
        d = self.s.get_deliverable(d["id"])
        self.assertEqual(d["cover_id"], picked["id"])  # explicit cover wins
        _, later = self.pub("index.html", "Later index", sub="p")
        self.assertEqual(self.s.get_deliverable(d["id"])["cover_id"], picked["id"])  # ... and stays

    def test_title_falls_back_to_folder_not_filename(self):
        p = self.write("page-07.html", "<p>no title at all</p>", sub="quarterly-review")
        meta, _ = self.s.publish(str(p), origin={"session_id": "s1"})
        self.assertEqual(meta["title"], "page-07")  # the page keeps its filename title
        self.assertEqual(self.s.get_deliverable(self.d_of(meta)["id"])["title"], "quarterly-review")

    def test_page_title_comes_from_the_page_not_the_filename(self):
        t = lambda h: storemod.extract_title(h.encode(), "fallback-name")
        self.assertEqual(t("<!--title: The ask--><h2 id=x>Decision requested</h2>"), "The ask")  # fragment pages carry a title marker
        self.assertEqual(t("<title>Real</title><!--title: Marker--><h1>H</h1>"), "Real")
        self.assertEqual(t("<h1>Heading</h1><!--title: Marker-->"), "Marker")
        self.assertEqual(t("<h2>Only an h2</h2>"), "Only an h2")
        self.assertEqual(t("<p>nothing</p>"), "fallback-name")

    def test_republish_never_moves_a_page(self):
        p, a = self.pub("one.html", "A", sub="p")
        _, b = self.pub("two.html", "B", sub="q")
        before = self.d_of(a)["id"]
        self.assertNotEqual(before, self.d_of(b)["id"])
        meta, created = self.s.publish(str(p), origin={"session_id": "s1"}, deliverable=self.d_of(b)["id"], cover=True)
        self.assertFalse(created)
        self.assertEqual(self.d_of(a)["id"], before)
        self.bump(p, page("A changed"))
        meta, _ = self.s.publish(str(p), origin={"session_id": "s1"})
        self.assertEqual(meta["current_version"], 2)
        self.assertEqual(self.d_of(a)["id"], before)

    def test_tool_returns_deliverable_info(self):
        p = self.write("t.html", page("Tool page"), sub="tp")
        out = json.loads(plug._tool_publish({"path": str(p), "deliverable": "Tool set"}, session_id="ts"))
        self.assertTrue(out["url"].endswith("#/a/" + out["id"]))
        self.assertTrue(out["deliverable_url"].endswith("#/d/" + out["deliverable"]["id"]))
        self.assertEqual(out["deliverable"]["title"], "Tool set")
        q = self.write("t2.html", page("Second"), sub="tp")
        out2 = json.loads(plug._tool_publish({"path": str(q), "deliverable": "Tool set", "cover": True}, session_id="ts"))
        self.assertEqual(out2["deliverable"]["id"], out["deliverable"]["id"])
        self.assertEqual(out2["deliverable"]["pages"], 2)
        self.assertTrue(out2["deliverable"]["is_cover"])


class TestScratch(DBase):
    def _job_file(self):
        d = self.s.root / "tmp" / "job-abc123" / "work"
        d.mkdir(parents=True)
        f = d / "copy-of-a-page.html"
        f.write_text(HTML, encoding="utf-8")
        return f

    def test_store_refuses_job_scratch_copies(self):
        f = self._job_file()
        with self.assertRaises(Refused) as cm:
            self.s.publish(str(f))
        self.assertEqual(cm.exception.code, "scratch_path")
        self.assertEqual(self.s.all_meta(), [])
        r = self.client.post(f"{API}/publish", json={"path": str(f)})
        self.assertEqual(r.status_code, 400)
        self.assertIn("error", json.loads(plug._tool_publish({"path": str(f)})))

    def test_hook_never_autopublishes_job_scratch(self):
        f = self._job_file()
        ok = self.write("real.html")
        plug._roots_cache = (0.0, ())
        # the store root is an allowed root (owned copies), so only the scratch filter keeps these out
        self.assertIn(str(self.s.root.resolve()) + "/", plug._root_prefixes())
        self.assertTrue(plug._is_scratch(str(f)))  # the hook filters it before spawning a thread; the store refuses it too
        self.assertFalse(plug._is_scratch(str(ok)))
        plug._on_post_tool_call(tool_name="write_file", args={"path": str(f), "content": HTML}, result="{}", session_id="sj")
        plug._on_post_tool_call(tool_name="patch", args={"patch": f"*** Update File: {f}\n"}, result="{}", session_id="sj")
        plug._on_post_tool_call(tool_name="write_file", args={"path": str(ok), "content": HTML}, result="{}", session_id="sj")
        for _ in range(100):
            if self.s.all_meta():
                break
            time.sleep(0.05)
        time.sleep(0.3)
        metas = self.s.all_meta()
        self.assertEqual([m["source_path"] for m in metas], [str(ok.resolve())])

    def test_existing_scratch_item_still_refreshes(self):
        # legacy items already sourced from a job dir keep working (they are only archived by the migration)
        f = self._job_file()
        legacy = self.s.items_dir / "old-copy-abcd"
        legacy.mkdir()
        meta = {"id": "old-copy-abcd", "title": "old copy", "kind": "html", "source_path": str(f), "owned": False, "created_at": storemod.now_iso(),
                "updated_at": storemod.now_iso(), "current_version": 0, "source_hash": "", "source_status": "ok", "pinned": False, "archived": False,
                "project": None, "origin": None, "thumb": {"version": None, "custom": False}, "src_stat": None}
        self.s._write_version(meta, f.read_bytes(), storemod.sha(f.read_bytes()), "publish", None)
        storemod.write_json(legacy / "meta.json", meta)
        m2, created = self.s.publish(str(f))
        self.assertFalse(created)
        self.assertEqual(m2["id"], "old-copy-abcd")


class TestEditing(DBase):
    def setUp(self):
        super().setUp()
        _, self.a = self.pub("a-deck.html", "Study", sub="p")
        _, self.b = self.pub("b.html", "Route B", sub="p")
        _, self.c = self.pub("c.html", "Route C", sub="p")
        _, self.x = self.pub("x.html", "Other", sub="q")
        self.did = self.d_of(self.a)["id"]
        self.xid = self.d_of(self.x)["id"]

    def test_patch_rename_pin_archive_reorder_cover(self):
        d = self.s.patch_deliverable(self.did, {"title": "Renamed", "pinned": True, "pages": [self.c["id"], self.b["id"]], "cover": self.b["id"]})
        self.assertEqual(d["title"], "Renamed")
        self.assertFalse(d["title_auto"])
        self.assertTrue(d["pinned"])
        self.assertEqual(d["cover_id"], self.b["id"])
        self.assertEqual([p["id"] for p in d["pages"]], [self.b["id"], self.c["id"], self.a["id"]])  # cover first, then the stored order
        self.assertEqual(self.s.list_deliverables()[0]["id"], self.did)  # pinned first
        self.s.patch_deliverable(self.did, {"archived": True})
        self.assertNotIn(self.did, [x["id"] for x in self.s.list_deliverables()])
        self.assertIn(self.did, [x["id"] for x in self.s.list_deliverables(archived=True)])
        with self.assertRaises(Refused):
            self.s.patch_deliverable(self.did, {"cover": self.x["id"]})
        with self.assertRaises(Refused):
            self.s.patch_deliverable(self.did, {"pages": ["nope-abcd"]})
        with self.assertRaises(Refused):
            self.s.patch_deliverable(self.did, {"title": "  "})

    def test_move_split_merge(self):
        d = self.s.move_page(self.b["id"], self.xid)
        self.assertEqual(sorted(p["id"] for p in d["pages"]), sorted([self.x["id"], self.b["id"]]))
        self.assertEqual(self.d_of(self.b)["id"], self.xid)
        self.assertEqual(self.s.get_deliverable(self.did)["page_count"], 2)
        # moving the cover hands the cover to the next page
        self.s.move_page(self.a["id"], self.xid)
        self.assertEqual(self.s.get_deliverable(self.did)["cover_id"], self.c["id"])
        # split out
        d = self.s.move_page(self.b["id"], None)
        self.assertNotIn(d["id"], (self.did, self.xid))
        self.assertEqual([p["id"] for p in d["pages"]], [self.b["id"]])
        self.assertEqual(self.d_of(self.b)["id"], d["id"])
        again = self.s.move_page(self.b["id"], None)  # already alone: no-op
        self.assertEqual(again["id"], d["id"])
        # moving the last page away removes the (now empty) deliverable
        self.s.move_page(self.c["id"], self.xid)
        with self.assertRaises(Refused):
            self.s.get_deliverable(self.did)
        # merge
        m = self.s.merge_deliverables(d["id"], self.xid)
        self.assertEqual(m["id"], self.xid)
        self.assertEqual(self.d_of(self.b)["id"], self.xid)
        self.assertEqual(m["page_count"], 4)
        with self.assertRaises(Refused):
            self.s.get_deliverable(d["id"])
        with self.assertRaises(Refused):
            self.s.merge_deliverables(self.xid, self.xid)
        with self.assertRaises(Refused):
            self.s.move_page(self.b["id"], "d-nope-aaaa")

    def test_pages_keep_ids_versions_comments_shares(self):
        t = self.s.add_thread(self.b["id"], None, "keep me")
        self.s.move_page(self.b["id"], self.xid)
        self.assertEqual(self.s.comments(self.b["id"])["threads"][0]["id"], t["id"])
        self.assertEqual(self.s.meta(self.b["id"])["current_version"], 1)
        r = self.client.get(f"{API}/items/{self.b['id']}")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["deliverable"]["id"], self.xid)

    def test_search_matches_page_titles(self):
        hits = self.s.list_deliverables(q="route c")
        self.assertEqual([h["id"] for h in hits], [self.did])
        self.assertEqual(hits[0]["matched_pages"], [{"id": self.c["id"], "title": "Route C"}])
        self.assertEqual(self.s.list_deliverables(q="zzz-nothing"), [])
        self.assertEqual(len(self.s.list_deliverables(q="study")), 1)  # deliverable title

    def test_single_page_pin_archive_stay_in_step_with_the_item(self):
        self.s.patch_deliverable(self.xid, {"pinned": True})
        self.assertTrue(self.s.meta(self.x["id"])["pinned"])
        self.s.patch(self.x["id"], {"pinned": False, "archived": True})
        d = self.s.get_deliverable(self.xid)
        self.assertFalse(d["pinned"])
        self.assertTrue(d["archived"])
        # a multi-page deliverable does not push its flags onto its pages
        self.s.patch_deliverable(self.did, {"pinned": True})
        self.assertFalse(self.s.meta(self.b["id"])["pinned"])

    def test_item_rename_shows_in_auto_titled_deliverable(self):
        self.s.patch(self.x["id"], {"title": "Renamed page"})
        self.assertEqual(self.s.get_deliverable(self.xid)["title"], "Renamed page")

    def test_archived_pages_hide_from_the_switcher(self):
        self.s.patch(self.c["id"], {"archived": True})
        d = self.s.get_deliverable(self.did)
        self.assertEqual(d["page_count"], 2)
        self.assertNotIn(self.c["id"], [p["id"] for p in d["pages"]])


class TestLegacyStore(DBase):
    def test_store_without_deliverable_data_reads_one_per_page(self):
        for i in range(3):
            self.pub(f"p{i}.html", f"Page {i}", sub="p")
        shutil.rmtree(self.s.deliv_dir)  # what an old (<=0.3) store looks like
        rows = self.s.list_deliverables()
        self.assertEqual(len(rows), 3)
        self.assertTrue(all(r["virtual"] and r["page_count"] == 1 for r in rows))
        self.assertEqual({r["id"] for r in rows}, {"d-" + m["id"] for m in self.s.all_meta()})
        self.assertFalse(self.s.deliv_dir.exists(), "reading must not write")
        first = rows[0]
        self.assertEqual(self.s.get_deliverable(first["id"])["pages"][0]["id"], first["cover_id"])

    def test_editing_a_virtual_deliverable_materialises_it_with_the_same_id(self):
        _, a = self.pub("a.html", "A")
        shutil.rmtree(self.s.deliv_dir)
        did = "d-" + a["id"]
        out = self.s.patch_deliverable(did, {"title": "Custom"})
        self.assertEqual(out["id"], did)
        self.assertFalse(out["virtual"])
        self.assertTrue(self.s._dpath(did).is_file())
        self.assertEqual(self.s.get_deliverable(did)["title"], "Custom")

    def test_publish_into_a_legacy_deliverable_by_session(self):
        _, a = self.pub("a.html", "A", sub="p")
        shutil.rmtree(self.s.deliv_dir)
        _, b = self.pub("b.html", "B", sub="p")
        self.assertEqual(self.d_of(b)["id"], "d-" + a["id"])
        self.assertEqual(self.s.get_deliverable("d-" + a["id"])["page_count"], 2)

    def test_deleted_page_and_corrupt_records_are_ignored(self):
        _, a = self.pub("a.html", "A", sub="p")
        _, b = self.pub("b.html", "B", sub="p")
        did = self.d_of(a)["id"]
        shutil.rmtree(self.s.items_dir / b["id"])
        self.assertEqual(self.s.get_deliverable(did)["page_count"], 1)
        (self.s.deliv_dir / "d-junk-aaaa.json").write_text("{not json")
        (self.s.deliv_dir / "notes.txt").write_text("x")
        self.assertEqual(len(self.s.list_deliverables()), 1)

    def test_bad_ids_are_404(self):
        for bad in ("nope", "d-", "../x", "d-x"):
            self.assertEqual(self.client.get(f"{API}/deliverables/{bad}").status_code, 404)


class TestApi(DBase):
    def test_item_endpoints_unchanged_and_enriched(self):
        p = self.write("a.html", page("A"), sub="p")
        r = self.client.post(f"{API}/publish", json={"path": str(p), "origin": {"session_id": "w1"}})
        self.assertEqual(r.status_code, 201)
        item = r.json()
        for k in ("id", "title", "viewer_url", "versions", "origin", "thumb", "share", "layout", "open_comments", "source_status"):
            self.assertIn(k, item)
        iid = item["id"]
        self.assertEqual(item["deliverable"]["page_count"], 1)
        listing = self.client.get(f"{API}/items").json()["items"]
        self.assertEqual([i["id"] for i in listing], [iid])
        self.assertEqual(listing[0]["deliverable_id"], item["deliverable"]["id"])
        self.assertEqual(self.client.get(f"{API}/desktop/items").json()["items"][0]["id"], iid)
        self.assertEqual(self.client.patch(f"{API}/items/{iid}", json={"title": "New"}).json()["title"], "New")
        self.assertEqual(self.client.get(f"{API}/items/{iid}/render").status_code, 200)
        self.assertEqual(self.client.post(f"{API}/items/{iid}/comments", json={"anchor": None, "body": "hi"}).status_code, 201)
        self.assertEqual(self.client.get(f"{API}/items/{iid}/comments").json()["threads"][0]["messages"][0]["body"], "hi")
        self.assertEqual(self.client.post(f"{API}/items/{iid}/share", json={}).status_code, 200)
        self.assertEqual(self.client.get(f"{API}/items/{iid}/share").json()["share"]["version"], 1)
        self.assertEqual(self.client.get(f"{API}/items/{iid}/poll").status_code, 200)
        self.assertEqual(self.client.get(f"{API}/items?archived=1").json()["items"], [])

    def test_deliverable_routes(self):
        pa = self.write("a-deck.html", page("The study"), sub="p")
        pb = self.write("b.html", page("Route B"), sub="p")
        pc = self.write("c.html", page("Other"), sub="q")
        ids = []
        for p in (pa, pb, pc):
            ids.append(self.client.post(f"{API}/publish", json={"path": str(p), "origin": {"session_id": "w1"}}).json())
        did, other = ids[0]["deliverable"]["id"], ids[2]["deliverable"]["id"]
        self.assertEqual(ids[1]["deliverable"]["id"], did)
        listing = self.client.get(f"{API}/deliverables").json()["deliverables"]
        self.assertEqual({d["id"]: d["page_count"] for d in listing}, {did: 2, other: 1})
        one = self.client.get(f"{API}/deliverables/{did}").json()
        self.assertEqual(one["title"], "The study")
        self.assertEqual([p["title"] for p in one["pages"]], ["The study", "Route B"])
        self.assertEqual(self.client.get(f"{API}/deliverables?q=route+b").json()["deliverables"][0]["matched_pages"][0]["title"], "Route B")
        self.assertEqual(self.client.get(f"{API}/deliverables?q=nothing-like-it").json()["deliverables"], [])
        r = self.client.patch(f"{API}/deliverables/{did}", json={"title": "Renamed", "pinned": True})
        self.assertEqual((r.json()["title"], r.json()["pinned"]), ("Renamed", True))
        self.assertEqual(self.client.patch(f"{API}/deliverables/{did}", json={"cover": "zzz-aaaa"}).status_code, 400)
        r = self.client.post(f"{API}/items/{ids[1]['id']}/move", json={"deliverable": other})
        self.assertEqual(r.json()["page_count"], 2)
        r = self.client.post(f"{API}/items/{ids[1]['id']}/move", json={"split": True})
        self.assertEqual(r.json()["page_count"], 1)
        new = r.json()["id"]
        self.assertEqual(self.client.post(f"{API}/items/{ids[1]['id']}/move", json={}).status_code, 400)
        r = self.client.post(f"{API}/deliverables/{new}/merge", json={"into": did})
        self.assertEqual(r.json()["page_count"], 2)
        self.assertEqual(self.client.post(f"{API}/deliverables/{did}/merge", json={}).status_code, 400)
        self.assertEqual(self.client.get(f"{API}/desktop/deliverables").status_code, 200)
        self.assertEqual(self.client.get(f"{API}/desktop/deliverables/{did}").json()["id"], did)
        self.assertEqual(self.client.patch(f"{API}/deliverables/{did}", content="x", headers={"content-type": "text/plain"}).status_code, 415)
