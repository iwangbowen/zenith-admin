-- 页面读权限码拆分：存量菜单节点仍绑定旧的操作码 mp:oauth:build，需同步为新的页面读码。
-- 页面读码会在运行时由「菜单授权」派生给角色，存量角色无需改 role.permissionCodes 即恢复页面级权限。
UPDATE "menus" SET "permission" = 'mp:oauth:view' WHERE "name" = 'MpOAuth' AND "permission" = 'mp:oauth:build';
