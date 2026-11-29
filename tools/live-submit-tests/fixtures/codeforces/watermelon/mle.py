memory = bytearray(512 * 1024 * 1024)
for index in range(0, len(memory), 4096):
    memory[index] = 1
