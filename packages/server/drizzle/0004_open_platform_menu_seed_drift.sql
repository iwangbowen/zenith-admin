-- 存量库菜单种子漂移修复：开放平台菜单重新编号、user 角色补开发者自助菜单
UPDATE "menus" SET "sort" = 2 WHERE "id" = 13020;--> statement-breakpoint
UPDATE "menus" SET "sort" = 3 WHERE "id" = 13030;--> statement-breakpoint
UPDATE "menus" SET "sort" = 4 WHERE "id" = 13040;--> statement-breakpoint
UPDATE "menus" SET "sort" = 5 WHERE "id" = 13050;--> statement-breakpoint
UPDATE "menus" SET "sort" = 6 WHERE "id" = 13060;--> statement-breakpoint
UPDATE "menus" SET "sort" = 7 WHERE "id" = 13070;--> statement-breakpoint
UPDATE "menus" SET "sort" = 8 WHERE "id" = 13080;--> statement-breakpoint
UPDATE "menus" SET "sort" = 9 WHERE "id" = 13090;--> statement-breakpoint
-- 空库在迁移后执行 seed，只为已有角色和菜单补关联。
INSERT INTO "role_menus" ("role_id", "menu_id")
SELECT 2, "id"
FROM "menus"
WHERE "id" IN (13020, 13090)
  AND EXISTS (SELECT 1 FROM "roles" WHERE "id" = 2)
ON CONFLICT DO NOTHING;
