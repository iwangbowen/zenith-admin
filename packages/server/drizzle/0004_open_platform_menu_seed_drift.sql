-- 存量库菜单种子漂移修复：开放平台菜单重新编号、user 角色补开发者自助菜单
UPDATE "menus" SET "sort" = 2 WHERE "id" = 13020;--> statement-breakpoint
UPDATE "menus" SET "sort" = 3 WHERE "id" = 13030;--> statement-breakpoint
UPDATE "menus" SET "sort" = 4 WHERE "id" = 13040;--> statement-breakpoint
UPDATE "menus" SET "sort" = 5 WHERE "id" = 13050;--> statement-breakpoint
UPDATE "menus" SET "sort" = 6 WHERE "id" = 13060;--> statement-breakpoint
UPDATE "menus" SET "sort" = 7 WHERE "id" = 13070;--> statement-breakpoint
UPDATE "menus" SET "sort" = 8 WHERE "id" = 13080;--> statement-breakpoint
UPDATE "menus" SET "sort" = 9 WHERE "id" = 13090;--> statement-breakpoint
INSERT INTO "role_menus" ("role_id", "menu_id") VALUES (2, 13020), (2, 13090) ON CONFLICT DO NOTHING;
