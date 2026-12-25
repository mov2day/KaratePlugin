Feature: Pets API - CRUD lifecycle
  Generated from petstore (openapi)

  Background:
    * url baseUrl
    * call read('classpath:common/auth.feature')

  @positive @op=createPet @domain=pets @crud @lock=pets
  Scenario: Pets lifecycle - create, read, update, delete
    # source: POST /pets
    # Covers: GET /pets/{petId}, PUT /pets/{petId}, DELETE /pets/{petId}
    * copy payload = read('classpath:data/pets.json')['createPet']
    * set payload.name = 'Buddy-' + karate.uuid()
    Given path 'pets'
    And request payload
    When method post
    Then status 201
    And match response contains deep read('classpath:schemas/pets.json')
    And assert (!Object.keys(response).includes("tag") || response["tag"] !== null) && (!Object.keys(response).includes("status") || response["status"] !== null)
    * def petId = response.id
    Given path 'pets', petId
    When method get
    Then status 200
    And match response contains deep read('classpath:schemas/pets.json')
    And assert (!Object.keys(response).includes("tag") || response["tag"] !== null) && (!Object.keys(response).includes("status") || response["status"] !== null)
    And match response.name == payload.name
    * copy updatePayload = read('classpath:data/pets.json')['updatePet']
    * set updatePayload.name = 'Buddy-' + karate.uuid()
    Given path 'pets', petId
    And request updatePayload
    When method put
    Then status 200
    And match response contains deep read('classpath:schemas/pets-update-pet.json')
    And assert (!Object.keys(response).includes("tag") || response["tag"] !== null) && (!Object.keys(response).includes("status") || response["status"] !== null) && (!Object.keys(response).includes("ownerEmail") || response["ownerEmail"] !== null)
    And match response.name == updatePayload.name
    Given path 'pets', petId
    When method delete
    Then status 204
    Given path 'pets', petId
    When method get
    Then status 404
