#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/landlock.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#define READ_TREE (LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR)
#define READ_EXEC (READ_TREE | LANDLOCK_ACCESS_FS_EXECUTE)
#define WRITE_TREE (LANDLOCK_ACCESS_FS_WRITE_FILE | LANDLOCK_ACCESS_FS_TRUNCATE | \
    LANDLOCK_ACCESS_FS_REMOVE_DIR | LANDLOCK_ACCESS_FS_REMOVE_FILE | \
    LANDLOCK_ACCESS_FS_MAKE_DIR | LANDLOCK_ACCESS_FS_MAKE_REG | LANDLOCK_ACCESS_FS_MAKE_SOCK | \
    LANDLOCK_ACCESS_FS_MAKE_FIFO | LANDLOCK_ACCESS_FS_MAKE_SYM | LANDLOCK_ACCESS_FS_REFER)
#define FILE_RIGHTS (LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_READ_FILE | \
    LANDLOCK_ACCESS_FS_WRITE_FILE | LANDLOCK_ACCESS_FS_TRUNCATE)

static void fail(const char *action, const char *path)
{
    fprintf(stderr, "UTR-030: %s %s: %s\n", action, path, strerror(errno));
    exit(125);
}

static void allow_fd(int ruleset, int fd, const char *path, unsigned long long rights)
{
    struct stat status;
    if (fd < 0 || fstat(fd, &status) < 0)
        fail("could not open isolation path", path);
    if (!S_ISDIR(status.st_mode))
        rights &= FILE_RIGHTS;
    struct landlock_path_beneath_attr grant = { .allowed_access = rights, .parent_fd = fd };
    if (syscall(SYS_landlock_add_rule, ruleset, LANDLOCK_RULE_PATH_BENEATH, &grant, 0) < 0)
        fail("could not grant isolation path", path);
}

static void allow_path(int ruleset, const char *path, unsigned long long rights)
{
    int flags = O_PATH | O_CLOEXEC;
    if (strncmp(path, "/shared/", 8) == 0)
        flags |= O_NOFOLLOW | O_DIRECTORY;
    int fd = open(path, flags);
    allow_fd(ruleset, fd, path, rights);
    close(fd);
}

// Pin each component before granting writes. Never follow an account-controlled link.
static int account_dir(int parent, const char *name)
{
    if (mkdirat(parent, name, 0700) < 0 && errno != EEXIST)
        fail("could not create account directory", name);
    int fd = openat(parent, name, O_PATH | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0)
        fail("invalid account directory", name);
    return fd;
}

static void allow_account(int ruleset, const char *path)
{
    int home = open(path, O_PATH | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    allow_fd(ruleset, home, path, READ_EXEC);
    const char *state[] = { ".codex", ".gemini", ".grok", ".agents", ".config", NULL };
    for (int i = 0; state[i]; i++) {
        int fd = account_dir(home, state[i]);
        allow_fd(ruleset, fd, state[i], READ_EXEC | WRITE_TREE);
        close(fd);
    }
    int local = account_dir(home, ".local");
    close(account_dir(local, "bin"));
    int share = account_dir(local, "share");
    int state_dir = account_dir(local, "state");
    allow_fd(ruleset, share, "share", READ_EXEC | WRITE_TREE);
    allow_fd(ruleset, state_dir, "state", READ_EXEC | WRITE_TREE);
    close(state_dir);
    close(share);
    close(local);
    close(home);
}

int main(int argc, char **argv)
{
    long abi = syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
    if (abi < 3) {
        fprintf(stderr, "UTR-030: This Docker host must provide Landlock ABI 3 or newer.\n");
        return 125;
    }
    struct landlock_ruleset_attr policy = {
        .handled_access_fs = READ_EXEC | WRITE_TREE | LANDLOCK_ACCESS_FS_MAKE_CHAR | LANDLOCK_ACCESS_FS_MAKE_BLOCK,
    };
    int ruleset = syscall(SYS_landlock_create_ruleset, &policy, sizeof(policy), 0);
    if (ruleset < 0)
        fail("could not create", "Landlock ruleset");
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--") == 0 && i + 1 < argc) {
            if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0 ||
                syscall(SYS_landlock_restrict_self, ruleset, 0) < 0)
                fail("could not apply", "Landlock ruleset");
            close(ruleset);
            execv(argv[i + 1], &argv[i + 1]);
            fail("could not start", argv[i + 1]);
        }
        if (i + 1 >= argc)
            break;
        if (strcmp(argv[i], "--account") == 0 && argv[i + 1][0] == '/') {
            allow_account(ruleset, argv[++i]);
            continue;
        }
        if (strcmp(argv[i], "--cwd") == 0) {
            if (chdir(argv[++i]) < 0)
                fail("could not enter", argv[i]);
            continue;
        }
        unsigned long long rights = 0;
        if (strcmp(argv[i], "--read") == 0)
            rights = READ_TREE;
        if (strcmp(argv[i], "--exec") == 0)
            rights = READ_EXEC;
        if (strcmp(argv[i], "--write") == 0)
            rights = READ_EXEC | WRITE_TREE;
        if (!rights || argv[i + 1][0] != '/')
            break;
        allow_path(ruleset, argv[++i], rights);
    }
    fprintf(stderr, "UTR-030: Invalid isolation arguments.\n");
    return 125;
}
